import os
import json
from io import BytesIO

import boto3
from PIL import Image, ImageOps, ImageDraw, ImageFont

S3_ENDPOINT = "https://storage.yandexcloud.net"
THUMB_SIZE = (300, 300)
THUMB_QUALITY = 85


def _get_s3():
    return boto3.client(
        "s3",
        endpoint_url=S3_ENDPOINT,
        aws_access_key_id=os.environ["AWS_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["AWS_SECRET_ACCESS_KEY"],
    )


def _parse_poster_key(object_id):
    """
    Ожидаем ключ вида: posters/<user_id>/<filename>.<ext>
    Возвращает (user_id, base_name, ext) или None.
    """
    if not object_id.startswith("posters/"):
        return None
    parts = object_id.split("/")
    if len(parts) != 3:
        return None
    _, user_id, filename = parts
    if not user_id or not filename:
        return None
    base_name, ext = os.path.splitext(filename)
    if not base_name:
        return None
    return user_id, base_name, ext.lower()


def _load_image(raw_bytes):
    img = Image.open(BytesIO(raw_bytes))
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    if img.mode != "RGB":
        if img.mode in ("RGBA", "LA", "P"):
            rgba = img.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[-1])
            img = bg
        else:
            img = img.convert("RGB")
    return img


def _read_crop(s3, bucket_name, user_id, base_name):
    """Читает JSON с координатами кадрирования (нормализованные 0..1)."""
    crop_key = f"crops/{user_id}/{base_name}.json"
    try:
        obj = s3.get_object(Bucket=bucket_name, Key=crop_key)
        data = json.loads(obj["Body"].read())
        x1 = float(data.get("x1", 0))
        y1 = float(data.get("y1", 0))
        x2 = float(data.get("x2", 1))
        y2 = float(data.get("y2", 1))
        x1, x2 = max(0.0, min(1.0, x1)), max(0.0, min(1.0, x2))
        y1, y2 = max(0.0, min(1.0, y1)), max(0.0, min(1.0, y2))
        if x2 - x1 > 0.01 and y2 - y1 > 0.01:
            return {"x1": x1, "y1": y1, "x2": x2, "y2": y2}
    except Exception:
        pass
    return None


def _make_thumb(img, crop):
    """Кадрирует по выбранной области и приводит к квадрату 300×300."""
    W, H = img.size
    if crop:
        left = int(round(crop["x1"] * W))
        top = int(round(crop["y1"] * H))
        right = int(round(crop["x2"] * W))
        bottom = int(round(crop["y2"] * H))
        left = max(0, min(W - 1, left))
        top = max(0, min(H - 1, top))
        right = max(left + 1, min(W, right))
        bottom = max(top + 1, min(H, bottom))
        cropped = img.crop((left, top, right, bottom))
        # Приводим к квадрату без искажений (если пользователь выделил чуть не квадрат)
        thumb = ImageOps.fit(cropped, THUMB_SIZE, method=Image.Resampling.LANCZOS)
    else:
        # fallback — центральная квадратная обрезка
        thumb = ImageOps.fit(img, THUMB_SIZE, method=Image.Resampling.LANCZOS)
    return thumb


def _draw_badge(thumb):
    """
    Добавляет в правый нижний угол бейдж 'SF 300x300'.
    Наглядное подтверждение, что превью сгенерировано Serverless-функцией.
    """
    overlay = Image.new("RGBA", thumb.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    text = "SF 300x300"
    try:
        font = ImageFont.load_default()
    except Exception:
        font = None

    # Размеры текста
    if font:
        bbox = draw.textbbox((0, 0), text, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    else:
        tw, th = 60, 10

    pad_x, pad_y = 7, 4
    margin = 8
    box_w = tw + pad_x * 2
    box_h = th + pad_y * 2
    x2 = thumb.size[0] - margin
    y2 = thumb.size[1] - margin
    x1 = x2 - box_w
    y1 = y2 - box_h

    # Полупрозрачная плашка
    draw.rounded_rectangle(
        [x1, y1, x2, y2],
        radius=6,
        fill=(15, 23, 42, 185),
        outline=(255, 255, 255, 90),
        width=1,
    )
    if font:
        draw.text((x1 + pad_x, y1 + pad_y - 1), text, fill=(255, 255, 255, 240), font=font)

    # Небольшая акцентная точка слева от текста? можно оставить чисто текст
    merged = Image.alpha_composite(thumb.convert("RGBA"), overlay).convert("RGB")
    return merged


def handler(event, context):
    bucket_name = os.environ["BUCKET_NAME"]
    s3 = _get_s3()
    results = []

    for msg in event.get("messages", []):
        details = msg.get("details", {})
        bucket_id = details.get("bucket_id") or bucket_name
        object_id = details.get("object_id", "")

        if not object_id:
            continue
        if object_id.startswith("thumbnails/") or object_id.startswith("meta/") or object_id.startswith("crops/"):
            results.append({"skipped": object_id, "reason": "own_artifact"})
            continue

        parsed = _parse_poster_key(object_id)
        if not parsed:
            results.append({"skipped": object_id, "reason": "not_a_user_poster"})
            continue

        user_id, base_name, ext = parsed
        if ext not in (".jpg", ".jpeg", ".png"):
            results.append({"skipped": object_id, "reason": f"unsupported_ext:{ext}"})
            continue

        try:
            obj = s3.get_object(Bucket=bucket_id, Key=object_id)
            raw = obj["Body"].read()

            img = _load_image(raw)
            original_size = img.size

            crop = _read_crop(s3, bucket_id, user_id, base_name)
            thumb = _make_thumb(img, crop)
            thumb = _draw_badge(thumb)

            out = BytesIO()
            thumb.save(out, format="JPEG", quality=THUMB_QUALITY, optimize=True)
            out.seek(0)

            thumb_key = f"thumbnails/{user_id}/{base_name}.jpg"
            s3.put_object(
                Bucket=bucket_id,
                Key=thumb_key,
                Body=out,
                ContentType="image/jpeg",
                CacheControl="public, max-age=86400",
            )

            meta_key = f"meta/{user_id}/{base_name}.json"
            meta = {
                "original_key": object_id,
                "thumb_key": thumb_key,
                "original_width": original_size[0],
                "original_height": original_size[1],
                "thumb_width": thumb.width,
                "thumb_height": thumb.height,
                "crop": crop or {"mode": "center_fit"},
                "status": "processed",
            }
            s3.put_object(
                Bucket=bucket_id,
                Key=meta_key,
                Body=json.dumps(meta, ensure_ascii=False),
                ContentType="application/json",
            )

            results.append({
                "processed": object_id,
                "thumb": thumb_key,
                "meta": meta_key,
                "crop_applied": bool(crop),
            })
        except Exception as exc:
            results.append({"error": str(exc), "object": object_id})

    return {"statusCode": 200, "results": results}