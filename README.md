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

## Входные переменные Terraform (`variables.tf`)

| Переменная | Описание | По умолчанию |
|---|---|---|
| `folder_id` | ID каталога Yandex Cloud | — (обязательно) |
| `zone` | Зона доступности | `ru-central1-a` |
| `ssh_public_key_path` | Путь к публичному SSH-ключу для ВМ | — (обязательно) |
| `bucket_name` | Глобально уникальное имя бакета Object Storage | `media-library-demo-2025` |

## Доступ к секретам и публикация артефактов
- **Авторизация Terraform:** выполняется через токен/профиль `yc CLI` без хранения секретов в репозитории (`.tfvars`, `.tfstate`, ключи добавлены в `.gitignore`).
- **Статика и код функции:** автоматически загружаются в бакет Object Storage ресурсами `yandex_storage_object` при выполнении `terraform apply`.

## REST API (CRUD) и проверка работы
- `GET /health` — проверка доступности бэкенда для ALB (`200 OK`)
- `GET /api/items` — получить список всех записей медиатеки
- `POST /api/items` — создать новую запись
- `PUT /api/items/<id>` — обновить существующую запись
- `DELETE /api/items/<id>` — удалить запись
- `POST /api/items/<id>/check-thumb` — проверить наличие превью `thumb_<name>`, созданного Cloud Function

## Мониторинг (Yandex Monium)
- Настроен дашборд по метрикам `Application Load Balancer` (количество запросов, время ответа, ошибки `5xx`).
- Настроен алерт с уведомлением при появлении ошибок `5xx` (проверен остановкой сервиса `media-backend` на ВМ).