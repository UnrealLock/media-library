import os
import json
import time
import urllib.request
import urllib.error
import uuid
import socket
from datetime import datetime
from functools import wraps

import boto3
from botocore.client import Config
import psycopg2
import psycopg2.errors
from psycopg2.extras import RealDictCursor
from flask import Flask, request, jsonify, session
from flask_cors import CORS
from werkzeug.security import generate_password_hash, check_password_hash

app = Flask(__name__)

@app.after_request
def add_backend_header(response):
    response.headers["X-Backend-Host"] = socket.gethostname()
    return response

app.secret_key = os.environ.get("SECRET_KEY", "dev-secret-key-change-in-production")
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_HTTPONLY"] = True
# Лимит для загрузки постеров (с учётом лимита API Gateway 3.5 МБ)
app.config["MAX_CONTENT_LENGTH"] = 3 * 1024 * 1024

CORS(app, supports_credentials=True)

DATABASE_URL = os.environ.get("DATABASE_URL")
BUCKET_NAME = os.environ.get("BUCKET_NAME", "media-library-bucket")
S3_ENDPOINT = "https://storage.yandexcloud.net"

ALLOWED_EXTENSIONS = (".jpg", ".jpeg", ".png")


def get_s3_client():
    return boto3.client(
        "s3",
        endpoint_url=S3_ENDPOINT,
        aws_access_key_id=os.environ["AWS_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["AWS_SECRET_ACCESS_KEY"],
        config=Config(signature_version="s3v4"),
    )


def get_json_body():
    """Надёжно достаёт JSON из тела, даже если Content-Type потерялся."""
    raw = request.get_data(as_text=True) or ""
    if raw:
        try:
            return json.loads(raw)
        except Exception:
            pass
    return request.get_json(silent=True) or {}


def get_db():
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL is not set")
    return psycopg2.connect(DATABASE_URL)


def get_cursor(conn):
    return conn.cursor(cursor_factory=RealDictCursor)


def init_db():
    """Создаёт таблицы в PostgreSQL. С retry на случай, если ВМ стартовала раньше БД."""
    last_err = None
    for attempt in range(10):
        try:
            conn = get_db()
            cur = get_cursor(conn)
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id SERIAL PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS items (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER REFERENCES users(id),
                    title TEXT NOT NULL,
                    category TEXT NOT NULL,
                    rating REAL DEFAULT 0,
                    review TEXT DEFAULT '',
                    poster_file TEXT DEFAULT '',
                    poster_url TEXT DEFAULT '',
                    thumb_url TEXT DEFAULT '',
                    processing_status TEXT DEFAULT 'pending',
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.commit()
            cur.close()
            conn.close()
            return
        except Exception as e:
            last_err = e
            print(f"[init_db] attempt {attempt + 1}/10 failed: {e}")
            time.sleep(3)
    raise RuntimeError(f"Could not initialize database: {last_err}")


def row_to_dict(row):
    return {
        "id": row["id"],
        "user_id": row["user_id"],
        "title": row["title"],
        "category": row["category"],
        "rating": row["rating"],
        "review": row["review"],
        "poster_file": row["poster_file"],
        "poster_url": row["poster_url"],
        "thumb_url": row["thumb_url"],
        "processing_status": row["processing_status"],
        "created_at": row["created_at"],
    }


def compute_poster_url(poster_file):
    if not poster_file:
        return ""
    return f"https://storage.yandexcloud.net/{BUCKET_NAME}/{poster_file}"


def compute_thumb_key(poster_file):
    if not poster_file:
        return ""
    if poster_file.startswith("posters/"):
        parts = poster_file.split("/")
        if len(parts) >= 3:
            user_id = parts[1]
            base_name = os.path.splitext(parts[2])[0]
            return f"thumbnails/{user_id}/{base_name}.jpg"
    return f"thumb_{poster_file}"


def validate_payload(data):
    title = (data.get("title") or "").strip()
    category = (data.get("category") or "").strip()
    if not title or not category:
        return None, "Поля title и category обязательны"
    try:
        rating = float(data.get("rating", 0))
    except (TypeError, ValueError):
        return None, "rating должен быть числом"
    if rating < 0 or rating > 10:
        return None, "rating должен быть от 0 до 10"
    poster_file = (data.get("poster_file") or "").strip()
    if poster_file and ".." in poster_file:
        return None, "Некорректный poster_file"
    return {
        "title": title,
        "category": category,
        "rating": rating,
        "review": (data.get("review") or "").strip(),
        "poster_file": poster_file,
        "poster_url": compute_poster_url(poster_file),
    }, None


def login_required(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        if "user_id" not in session:
            return jsonify({"error": "Требуется вход"}), 401
        return f(*args, **kwargs)
    return wrapper


# ---------- Health ----------

@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok"}), 200


# ---------- Auth ----------

@app.route("/api/register", methods=["POST"])
def register():
    data = get_json_body()
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""

    if len(username) < 3:
        return jsonify({"error": "Логин должен быть не короче 3 символов"}), 400
    if len(password) < 6:
        return jsonify({"error": "Пароль должен быть не короче 6 символов"}), 400

    conn = get_db()
    cur = get_cursor(conn)
    try:
        cur.execute(
            "INSERT INTO users (username, password_hash, created_at) VALUES (%s, %s, %s)",
            (username, generate_password_hash(password), datetime.utcnow().isoformat()),
        )
        conn.commit()
    except psycopg2.errors.UniqueViolation:
        conn.rollback()
        return jsonify({"error": "Пользователь с таким логином уже существует"}), 409
    finally:
        cur.close()
        conn.close()

    return jsonify({"message": "Пользователь создан"}), 201


@app.route("/api/login", methods=["POST"])
def login():
    data = get_json_body()
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""

    conn = get_db()
    cur = get_cursor(conn)
    cur.execute("SELECT * FROM users WHERE username = %s", (username,))
    user = cur.fetchone()
    cur.close()
    conn.close()

    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Неверный логин или пароль"}), 401

    session["user_id"] = user["id"]
    session["username"] = user["username"]
    return jsonify({"id": user["id"], "username": user["username"]}), 200


@app.route("/api/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify({"message": "Выход выполнен"}), 200


@app.route("/api/me", methods=["GET"])
def me():
    if "user_id" not in session:
        return jsonify({"error": "Не авторизован"}), 401
    return jsonify({"id": session["user_id"], "username": session.get("username")})


# ---------- Upload poster with crop ----------

@app.route("/api/upload-poster", methods=["POST"])
@login_required
def upload_poster():
    if "file" not in request.files:
        return jsonify({"error": "Файл не выбран"}), 400
    file = request.files["file"]
    if not file.filename:
        return jsonify({"error": "Файл не выбран"}), 400

    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in ALLOWED_EXTENSIONS:
        return jsonify({"error": "Допустимы только .jpg и .png"}), 400

    content_type = "image/jpeg" if ext in (".jpg", ".jpeg") else "image/png"
    file_uuid = uuid.uuid4().hex
    key = f"posters/{session['user_id']}/{file_uuid}{ext}"

    # Координаты области кадрирования (нормализованные 0..1)
    crop_data = {}
    try:
        cx1 = request.form.get("crop_x1")
        cy1 = request.form.get("crop_y1")
        cx2 = request.form.get("crop_x2")
        cy2 = request.form.get("crop_y2")
        if all(v is not None for v in (cx1, cy1, cx2, cy2)):
            x1, y1, x2, y2 = map(float, (cx1, cy1, cx2, cy2))
            x1, x2 = max(0.0, min(1.0, x1)), max(0.0, min(1.0, x2))
            y1, y2 = max(0.0, min(1.0, y1)), max(0.0, min(1.0, y2))
            if x2 > x1 and y2 > y1:
                crop_data = {"x1": x1, "y1": y1, "x2": x2, "y2": y2}
    except (TypeError, ValueError):
        crop_data = {}

    try:
        s3 = get_s3_client()

        # ВАЖНО: сначала сохраняем crop-JSON, чтобы к моменту срабатывания
        # триггера на posters/ функция гарантированно нашла координаты.
        if crop_data:
            crop_key = f"crops/{session['user_id']}/{file_uuid}.json"
            s3.put_object(
                Bucket=BUCKET_NAME,
                Key=crop_key,
                Body=json.dumps(crop_data),
                ContentType="application/json",
            )

        s3.upload_fileobj(file, BUCKET_NAME, key, ExtraArgs={"ContentType": content_type})
    except Exception as e:
        return jsonify({"error": f"Ошибка загрузки в Object Storage: {e}"}), 500

    return jsonify({
        "key": key,
        "url": f"https://storage.yandexcloud.net/{BUCKET_NAME}/{key}",
        "thumb_key": compute_thumb_key(key),
    }), 201


# ---------- Items CRUD ----------

@app.route("/api/items", methods=["GET"])
@login_required
def list_items():
    conn = get_db()
    cur = get_cursor(conn)
    cur.execute(
        "SELECT * FROM items WHERE user_id = %s ORDER BY id DESC",
        (session["user_id"],),
    )
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify([row_to_dict(r) for r in rows])


@app.route("/api/items/<int:item_id>", methods=["GET"])
@login_required
def get_item(item_id):
    conn = get_db()
    cur = get_cursor(conn)
    cur.execute(
        "SELECT * FROM items WHERE id = %s AND user_id = %s",
        (item_id, session["user_id"]),
    )
    row = cur.fetchone()
    cur.close()
    conn.close()
    if not row:
        return jsonify({"error": "Not found"}), 404
    return jsonify(row_to_dict(row))


@app.route("/api/items", methods=["POST"])
@login_required
def create_item():
    data = get_json_body()
    payload, err = validate_payload(data)
    if err:
        return jsonify({"error": err}), 400

    now = datetime.utcnow().isoformat()
    conn = get_db()
    cur = get_cursor(conn)
    cur.execute(
        """
        INSERT INTO items (user_id, title, category, rating, review, poster_file, poster_url, thumb_url, processing_status, created_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, '', 'pending', %s)
        RETURNING *
        """,
        (
            session["user_id"],
            payload["title"],
            payload["category"],
            payload["rating"],
            payload["review"],
            payload["poster_file"],
            payload["poster_url"],
            now,
        ),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row_to_dict(row)), 201


@app.route("/api/items/<int:item_id>", methods=["PUT"])
@login_required
def update_item(item_id):
    data = get_json_body()
    payload, err = validate_payload(data)
    if err:
        return jsonify({"error": err}), 400

    conn = get_db()
    cur = get_cursor(conn)
    cur.execute(
        "SELECT * FROM items WHERE id = %s AND user_id = %s",
        (item_id, session["user_id"]),
    )
    row = cur.fetchone()
    if not row:
        cur.close()
        conn.close()
        return jsonify({"error": "Not found"}), 404

    poster_changed = row["poster_file"] != payload["poster_file"]
    status = "pending" if poster_changed else row["processing_status"]
    thumb_url = "" if poster_changed else row["thumb_url"]

    cur.execute(
        """
        UPDATE items
        SET title = %s, category = %s, rating = %s, review = %s, poster_file = %s, poster_url = %s, thumb_url = %s, processing_status = %s
        WHERE id = %s
        RETURNING *
        """,
        (
            payload["title"],
            payload["category"],
            payload["rating"],
            payload["review"],
            payload["poster_file"],
            payload["poster_url"],
            thumb_url,
            status,
            item_id,
        ),
    )
    updated = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row_to_dict(updated))


@app.route("/api/items/<int:item_id>", methods=["DELETE"])
@login_required
def delete_item(item_id):
    conn = get_db()
    cur = get_cursor(conn)
    cur.execute(
        "DELETE FROM items WHERE id = %s AND user_id = %s",
        (item_id, session["user_id"]),
    )
    deleted = cur.rowcount
    conn.commit()
    cur.close()
    conn.close()
    if deleted == 0:
        return jsonify({"error": "Not found"}), 404
    return jsonify({"deleted": item_id}), 200


@app.route("/api/items/<int:item_id>/check-thumb", methods=["POST"])
@login_required
def check_thumb(item_id):
    conn = get_db()
    cur = get_cursor(conn)
    cur.execute(
        "SELECT * FROM items WHERE id = %s AND user_id = %s",
        (item_id, session["user_id"]),
    )
    row = cur.fetchone()
    if not row:
        cur.close()
        conn.close()
        return jsonify({"error": "Not found"}), 404

    thumb_key = compute_thumb_key(row["poster_file"])
    if not thumb_key:
        cur.close()
        conn.close()
        return jsonify({"error": "У записи нет постера"}), 400

    thumb_url = f"https://storage.yandexcloud.net/{BUCKET_NAME}/{thumb_key}"

    exists = False
    try:
        req = urllib.request.Request(thumb_url, method="HEAD")
        with urllib.request.urlopen(req, timeout=3) as resp:
            exists = resp.status == 200
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ConnectionError):
        exists = False

    if exists:
        cur.execute(
            "UPDATE items SET thumb_url = %s, processing_status = 'processed' WHERE id = %s",
            (thumb_url, item_id),
        )
        conn.commit()

    cur.execute("SELECT * FROM items WHERE id = %s", (item_id,))
    updated = cur.fetchone()
    cur.close()
    conn.close()
    return jsonify({
        "item": row_to_dict(updated),
        "thumb_exists": exists,
        "message": "Превью готово (Serverless)" if exists else "Превью ещё не готово",
    })

init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000)