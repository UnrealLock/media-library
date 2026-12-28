FROM python:3.11-slim

WORKDIR /app

# Зависимости ставим отдельным слоем — кешируется при изменении только app.py
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .

EXPOSE 5000

# Переменные окружения (BUCKET_NAME, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
# SECRET_KEY, DB_PATH) передавайте через `docker run -e ...` или docker-compose.
# В образ они НЕ запекаются.

CMD ["gunicorn", "--bind", "0.0.0.0:5000", "--workers", "2", "--timeout", "60", "--access-logfile", "-", "app:app"]