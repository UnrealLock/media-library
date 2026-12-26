import os
import json
from io import BytesIO

import boto3
from PIL import Image

S3_ENDPOINT = "https://storage.yandexcloud.net"
THUMB_WIDTH = 300


def handler(event, context):
    """Триггер Object Storage: при загрузке постера создаёт thumb_<name> и meta_<name>.json."""
    bucket_name = os.environ["BUCKET_NAME"]

    s3 = boto3.client(
        "s3",
        endpoint_url=S3_ENDPOINT,
        aws_access_key_id=os.environ["AWS_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["AWS_SECRET_ACCESS_KEY"],
    )

    messages = event.get("messages", [])
    results = []

    for msg in messages:
        details = msg.get("details", {})
        bucket_id = details.get("bucket_id") or bucket_name
        object_id = details.get("object_id", "")

        if not object_id:
            continue

        # Защита от рекурсии: не обрабатываем свои же результаты и метаданные
        if object_id.startswith("thumb_") or object_id.startswith("meta_"):
            results.append({"skipped": object_id, "reason": "already_processed"})
            continue

        try:
            obj = s3.get_object(Bucket=bucket_id, Key=object_id)
            raw = obj["Body"].read()

            img = Image.open(BytesIO(raw))
            img.thumbnail((THUMB_WIDTH, THUMB_WIDTH * 4))

            if img.mode != "RGB":
                img = img.convert("RGB")

            out = BytesIO()
            img.save(out, format="JPEG", quality=85)
            out.seek(0)

            thumb_key = f"thumb_{object_id}"
            s3.put_object(
                Bucket=bucket_id,
                Key=thumb_key,
                Body=out,
                ContentType="image/jpeg",
            )

            meta_key = f"meta_{object_id}.json"
            meta = {
                "original_key": object_id,
                "thumb_key": thumb_key,
                "width": img.width,
                "height": img.height,
                "status": "processed",
            }
            s3.put_object(
                Bucket=bucket_id,
                Key=meta_key,
                Body=json.dumps(meta),
                ContentType="application/json",
            )

            results.append({"processed": object_id, "thumb": thumb_key})
        except Exception as exc:
            results.append({"error": str(exc), "object": object_id})

    return {"statusCode": 200, "results": results}