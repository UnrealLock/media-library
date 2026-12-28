import os
import json
from io import BytesIO

import boto3
from PIL import Image, ImageOps

S3_ENDPOINT = "https://storage.yandexcloud.net"
THUMB_SIZE = (300, 300)  # квадрат: 300x300, обрезка по центру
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
    Возвращает (user_id, base_name, ext) или None, если ключ не подходит.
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
    # Учитываем EXIF-ориентацию (фото с телефонов)
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    # Приводим к RGB (у PNG может быть альфа-канал, у JPEG — палитра)
    if img.mode != "RGB":
        # Если есть альфа — наложим на белый фон
        if img.mode in ("RGBA", "LA", "P"):
            rgba = img.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[-1])
            img = bg
        else:
            img = img.convert("RGB")
    return img


def _make_thumbnail(img):
    """Квадратное превью 300x300 с обрезкой по центру (без искажений)."""
    return ImageOps.fit(img, THUMB_SIZE, method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))


def handler(event, context):
    """
    Триггер Object Storage (create на объекты с префиксом posters/).
    Для каждого постера создаёт:
      - thumbnails/<user_id>/<base_name>.jpg  — квадратное превью 300x300
      - meta/<user_id>/<base_name>.json       — метаданные обработки
    """
    bucket_name = os.environ["BUCKET_NAME"]
    s3 = _get_s3()

    messages = event.get("messages", [])
    results = []

    for msg in messages:
        details = msg.get("details", {})
        bucket_id = details.get("bucket_id") or bucket_name
        object_id = details.get("object_id", "")

        if not object_id:
            continue

        # Защита от рекурсии: свои результаты и метаданные не обрабатываем
        if object_id.startswith("thumbnails/") or object_id.startswith("meta/"):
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

            thumb = _make_thumbnail(img)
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
            })
        except Exception as exc:
            results.append({"error": str(exc), "object": object_id})

    return {"statusCode": 200, "results": results}