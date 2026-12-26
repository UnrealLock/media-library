import os
import sqlite3
import urllib.request
import urllib.error
from datetime import datetime
from flask import Flask, request, jsonify
from flask_cors import CORS

app = Flask(__name__)
CORS(app)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DB_PATH", os.path.join(BASE_DIR, "data", "media.db"))
BUCKET_NAME = os.environ.get("BUCKET_NAME", "media-library-bucket")


def get_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            category TEXT NOT NULL,
            rating REAL DEFAULT 0,
            review TEXT DEFAULT '',
            poster_file TEXT DEFAULT 'poster1.jpg',
            poster_url TEXT DEFAULT '',
            thumb_url TEXT DEFAULT '',
            processing_status TEXT DEFAULT 'pending',
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    conn.close()


def row_to_dict(row):
    return {
        "id": row["id"],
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
    poster_file = (data.get("poster_file") or "poster1.jpg").strip()
    poster_url = (
        f"https://storage.yandexcloud.net/{BUCKET_NAME}/{poster_file}"
        if poster_file
        else ""
    )
    return {
        "title": title,
        "category": category,
        "rating": rating,
        "review": (data.get("review") or "").strip(),
        "poster_file": poster_file,
        "poster_url": poster_url,
    }, None


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok"}), 200


@app.route("/api/items", methods=["GET"])
def list_items():
    conn = get_db()
    rows = conn.execute("SELECT * FROM items ORDER BY id DESC").fetchall()
    conn.close()
    return jsonify([row_to_dict(r) for r in rows])


@app.route("/api/items/<int:item_id>", methods=["GET"])
def get_item(item_id):
    conn = get_db()
    row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    if not row:
        return jsonify({"error": "Not found"}), 404
    return jsonify(row_to_dict(row))


@app.route("/api/items", methods=["POST"])
def create_item():
    data = request.get_json(silent=True) or {}
    payload, err = validate_payload(data)
    if err:
        return jsonify({"error": err}), 400

    now = datetime.utcnow().isoformat()
    conn = get_db()
    cur = conn.execute(
        """
        INSERT INTO items (title, category, rating, review, poster_file, poster_url, thumb_url, processing_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, '', 'pending', ?)
        """,
        (
            payload["title"],
            payload["category"],
            payload["rating"],
            payload["review"],
            payload["poster_file"],
            payload["poster_url"],
            now,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM items WHERE id = ?", (cur.lastrowid,)).fetchone()
    conn.close()
    return jsonify(row_to_dict(row)), 201


@app.route("/api/items/<int:item_id>", methods=["PUT"])
def update_item(item_id):
    data = request.get_json(silent=True) or {}
    payload, err = validate_payload(data)
    if err:
        return jsonify({"error": err}), 400

    conn = get_db()
    row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"error": "Not found"}), 404

    # Если файл постера поменяли — сбрасываем превью обратно в pending
    status = (
        "pending"
        if row["poster_file"] != payload["poster_file"]
        else row["processing_status"]
    )
    thumb_url = "" if row["poster_file"] != payload["poster_file"] else row["thumb_url"]

    conn.execute(
        """
        UPDATE items
        SET title = ?, category = ?, rating = ?, review = ?, poster_file = ?, poster_url = ?, thumb_url = ?, processing_status = ?
        WHERE id = ?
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
    conn.commit()
    updated = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    return jsonify(row_to_dict(updated))


@app.route("/api/items/<int:item_id>", methods=["DELETE"])
def delete_item(item_id):
    conn = get_db()
    cur = conn.execute("DELETE FROM items WHERE id = ?", (item_id,))
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return jsonify({"error": "Not found"}), 404
    return jsonify({"deleted": item_id}), 200


@app.route("/api/items/<int:item_id>/check-thumb", methods=["POST"])
def check_thumb(item_id):
    """Проверяет наличие превью thumb_<poster_file> в публичном бакете,
    созданного Serverless-функцией, и обновляет запись."""
    conn = get_db()
    row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"error": "Not found"}), 404

    poster_file = row["poster_file"]
    thumb_name = poster_file if poster_file.startswith("thumb_") else f"thumb_{poster_file}"
    thumb_url = f"https://storage.yandexcloud.net/{BUCKET_NAME}/{thumb_name}"

    exists = False
    try:
        req = urllib.request.Request(thumb_url, method="HEAD")
        with urllib.request.urlopen(req, timeout=3) as resp:
            exists = resp.status == 200
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError):
        exists = False

    if exists:
        conn.execute(
            "UPDATE items SET thumb_url = ?, processing_status = 'processed' WHERE id = ?",
            (thumb_url, item_id),
        )
        conn.commit()

    updated = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    return jsonify(
        {
            "item": row_to_dict(updated),
            "thumb_exists": exists,
            "message": "Превью готово (Serverless)" if exists else "Превью ещё не готово",
        }
    )


init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000)