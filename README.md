# Media Library — Yandex Cloud Project

Проект на тему: «Личная медиатека / Каталог книг и фильмов».

## Стек
- **Backend:** Python 3.11, Flask, Flask-CORS, SQLite (`/opt/media-backend/data/media.db`)
- **Frontend:** HTML/CSS/JS (без сборщиков), раздаётся из Object Storage
- **Infra:** Terraform (`yandex-cloud/yandex` >= 0.259), Yandex Cloud: VPC, Compute, Object Storage, ALB, Cloud Functions
- **Serverless:** Cloud Function (Pillow) — по триггеру Object Storage генерирует `thumb_<name>` и `meta_<name>.json`

## Архитектура
Browser
- http://<ALB_IP>/ → ALB → VM (Nginx) → proxy_pass → Bucket/index.html
- http://<ALB_IP>/api/... → ALB → VM (Nginx) → Flask (127.0.0.1:5000)
- http://<ALB_IP>/health → ALB → VM (Nginx) → Flask /health
- https://storage.yandexcloud.net/<bucket>/style.css, app.js, poster*.jpg
Object Storage напрямую (public-read)

Загрузка постера в бакет => Object Storage Trigger (prefix=poster)
=> Cloud Function => thumb_<name>, meta_<name>.json в тот же бакет
=> Фронтенд вызывает POST /api/items/<id>/check-thumb и показывает превью.

## Запуск
### 1. Предварительно
- Установите `yc` CLI и выполните `yc init` (Terraform возьмёт токен из конфига).
- Установите локально: `terraform`, `python3.11`, `pip`, `zip`.
- Сгенерируйте SSH-ключ (если нет): `ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519`.
- Положите в `frontend/` два постера `poster1.jpg` и `poster2.jpg` (опционально — можно загрузить позже вручную).
- Скопируйте `terraform/terraform.tfvars.example` → `terraform/terraform.tfvars`, впишите `folder_id`, путь к SSH-ключу и уникальное имя бакета.
### 2. Деплой
```bash
cd terraform
terraform init
terraform plan
terraform apply -auto-approve
```
### 3. Получить адреса
```bash
terraform output -raw alb_public_ip
terraform output -raw vm_public_ip
terraform output -raw bucket_url
``` 
