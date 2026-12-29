# Media Library — Личная медиатека

Учебный проект: веб-приложение для ведения личной медиатеки (книги, фильмы, сериалы) с
CRUD-операциями, регистрацией пользователей, загрузкой постеров в Object Storage,
Serverless-обработкой превью (кадрирование и генерация 300×300), балансировщиком нагрузки
на две ВМ, общей базой данных Managed PostgreSQL, API Gateway и мониторингом в Yandex Cloud.

---

## Архитектура и потоки запросов

```text
Клиент (браузер)
    │  HTTPS
    ▼
Yandex API Gateway (media-proxy)
    │  HTTP-проксирование (проброс Cookie и Content-Type)
    ▼
Yandex Application Load Balancer (media-library-alb)
    │  healthcheck GET /health каждые 10s (3 успешных/неуспешных подряд)
    ├───────────────────────────────┐
    ▼                               ▼
ВМ media-library-vm             ВМ media-library-vm-2
(Ubuntu 24.04, 10.10.0.x)       (Ubuntu 24.04, 10.10.0.y)
    ├── nginx :80                   ├── nginx :80
    │     ├── /  → S3 index.html    │     ├── /  → S3 index.html
    │     ├── /api/* → gunicorn     │     ├── /api/* → gunicorn
    │     └── /health → gunicorn    │     └── /health → gunicorn
    └── gunicorn (Flask) :5000      └── gunicorn (Flask) :5000
          │                               │
          └───────────────┬───────────────┘
                          ▼
            Yandex Managed PostgreSQL
            (media-library-pg, порт 6432, БД media_db)
                          │
                          ▼
            Yandex Object Storage:
              ├── index.html, style.css, app.js, function.zip
              ├── posters/<uid>/<uuid>.<ext>
              ├── crops/<uid>/<uuid>.json
              ├── thumbnails/<uid>/<uuid>.jpg
              └── meta/<uid>/<uuid>.json
                          ▲
                          │ триггер на create в posters/
            Yandex Cloud Function (media-library-thumbnail-handler)
              └── читает crop, вырезает область, делает 300×300, рисует SF 300x300
```

**Путь пользовательского запроса:**
1. Браузер обращается к API Gateway по HTTPS.
2. API Gateway проксирует запрос на публичный IP ALB (пробрасывая `Cookie` и `Content-Type`).
3. ALB проверяет здоровье обеих ВМ по `GET /health` и распределяет трафик между HEALTHY-таргетами в target group.
4. nginx на выбранной ВМ отдаёт `index.html` из Object Storage (прокси на `storage.yandexcloud.net`) либо передаёт `/api/*` в локальный gunicorn.
5. Flask валидирует подписанную cookie-сессию (`SECRET_KEY` одинаковый на обеих ВМ, поэтому сессия валидна независимо от того, на какую ВМ попал запрос), работает с общей Managed PostgreSQL и Object Storage.
6. При загрузке постера в `posters/` срабатывает триггер Object Storage → Cloud Function, которая читает `crops/...json`, вырезает выделенную область, делает квадратное превью 300×300 с бейджем `SF 300x300` и сохраняет его в `thumbnails/`.

---

## Стек и версии

| Компонент | Технология | Версия |
|---|---|---|
| Backend | Python + Flask + Gunicorn | Python 3.12 (Ubuntu 24.04), Flask 3.0.3, Werkzeug 3.0.3, Gunicorn 22.0.0 |
| Драйвер БД | psycopg2-binary | 2.9.10 |
| БД | Yandex Managed PostgreSQL | PostgreSQL 15 (порт 6432, `s2.micro`, 16 ГБ SSD) |
| Frontend | Vanilla JS + HTML + CSS | — |
| Serverless | Yandex Cloud Functions | runtime `python311`, Pillow 10.4.0, boto3 1.34.144 |
| Хранилище | Yandex Object Storage (S3) | — |
| Инфраструктура | Terraform | ≥ 1.5.0, провайдер `yandex-cloud/yandex` ≥ 0.259.0 |
| Балансировщик | Yandex Application Load Balancer (ALB) | 2 ВМ в одной target group |
| API Gateway | Yandex API Gateway | OpenAPI 3.0 (HTTP-интеграция) |
| Сеть | Yandex VPC | подсеть `10.10.0.0/24`, зона `ru-central1-a` |
| Мониторинг | Yandex Monium | дашборд через Terraform, алерт вручную |

---

## Структура проекта

```text
media-library/
├── backend/
│   ├── app.py                 # Flask: auth, CRUD, upload-poster, check-thumb (PostgreSQL)
│   └── requirements.txt       # Flask, Werkzeug, gunicorn, boto3, psycopg2-binary
├── frontend/
│   ├── index.html             # шаблон с __BUCKET_URL__, модалка кадрирования
│   ├── app.js                 # auth, CRUD, кроппер, превью
│   ├── style.css
│   └── poster1.jpg, poster2.jpg
├── cloud-function/
│   ├── handler.py             # вырезает crop, делает 300×300, рисует SF 300x300
│   ├── requirements.txt       # boto3, Pillow
│   └── build.sh               # сборка function.zip
├── terraform/
│   ├── main.tf                # VPC, IAM, PostgreSQL, бакет, 2 ВМ, ALB, функция, API Gateway, дашборд
│   ├── variables.tf
│   ├── terraform.tfvars       # НЕ коммитится
│   ├── outputs.tf
│   └── cloud-init.yaml.tftpl
├── .gitignore
└── README.md
```

---

## Развёртывание с нуля

### 1. Предварительные требования

**Аккаунт Yandex Cloud:**
- Зарегистрированный аккаунт Yandex Cloud.
- Активный платёжный аккаунт (нужен для ВМ, Managed PostgreSQL, ALB).
- Созданный каталог (folder).
- Роль `editor` или `admin` на каталог (для создания сервисных аккаунтов, VPC, ВМ, бакета, ALB, Cloud Functions, API Gateway и Managed PostgreSQL).

**Установленные инструменты:**
- **Git** — клонирование репозитория.
- **Terraform** ≥ 1.5.0.
- **Yandex Cloud CLI (`yc`)** — авторизация и получение IAM-токена.
- **Python 3.11+**, **pip**, **zip**, **bash** — сборка Serverless-функции.
- **ssh-keygen** (OpenSSH) — генерация SSH-ключа.

> Инструкции даны для Linux/macOS/WSL. На Windows без WSL установите инструменты через winget/установщики, команды адаптируйте под PowerShell.

---

### 2. Установка инструментов

#### Git
Ubuntu/Debian/WSL:
```bash
sudo apt update
sudo apt install -y git
```
macOS:
```bash
brew install git
```
Проверка: `git --version`

#### Terraform
Ubuntu/Debian/WSL:
```bash
sudo apt-get update && sudo apt-get install -y gnupg software-properties-common curl
curl -fsSL https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/hashicorp.list
sudo apt update
sudo apt install -y terraform
```
macOS:
```bash
brew tap hashicorp/tap
brew install hashicorp/tap/terraform
```
Проверка: `terraform version` (≥ 1.5.0).

#### Yandex Cloud CLI (`yc`)
```bash
curl -sSL https://storage.yandexcloud.net/yandexcloud-yc/install.sh | bash
```
Перезапустите терминал (`source ~/.bashrc`) и проверьте: `yc version`

#### Python, pip, zip
```bash
sudo apt update
sudo apt install -y python3 python3-pip python3-venv zip
python3 --version
```

---

### 3. Первичная настройка Yandex Cloud CLI

```bash
yc init
```
Укажите способ авторизации (OAuth), облако, каталог и зону доступности по умолчанию **`ru-central1-a`**.

Проверка:
```bash
yc config list
```

Получите ID каталога:
```bash
yc config get folder-id
```

Получите временный IAM-токен для Terraform (действует ~12 часов):
```bash
export YC_TOKEN=$(yc iam create-token)
```

> Terraform-провайдер `yandex` автоматически подхватывает `YC_TOKEN` из окружения.

---

### 4. Подготовка SSH-ключа

```bash
mkdir -p ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/media-library-key -C "media-library"
```
Появятся:
- `~/.ssh/media-library-key` — приватный (не коммитить);
- `~/.ssh/media-library-key.pub` — публичный (путь указывается в `terraform.tfvars`).

---

### 5. Клонирование репозитория

```bash
git clone <url-репозитория>
cd media-library
```

Проверьте, что в репозитории нет секретов и состояния:
```bash
ls -la terraform/
# не должно быть terraform.tfvars, *.tfstate*, .terraform/
```
Файл `terraform/.terraform.lock.hcl` **должен быть в репозитории**.

---

### 6. Переменные Terraform

Создайте `terraform/terraform.tfvars` (он в `.gitignore`):

```hcl
folder_id           = "b1gxxxxxxxxxxxxxxxxx"
zone                = "ru-central1-a"
ssh_public_key_path = "/home/<user>/.ssh/media-library-key.pub"
bucket_name         = "media-library-<уникальный-суффикс>"
```

Где:
- `folder_id` — вывод `yc config get folder-id`;
- `ssh_public_key_path` — абсолютный путь к `.pub`-файлу;
- `bucket_name` — глобально уникальное имя бакета (строчные латинские буквы, цифры, дефисы, 3–63 символа).

---

### 7. Сборка Serverless-функции

```bash
cd cloud-function
bash build.sh
cd ..
```

Скрипт установит `boto3==1.34.144` и `Pillow==10.4.0` под `manylinux2014_x86_64` / Python 3.11, очистит лишнее и упакует `function.zip`.

Проверка:
```bash
ls -lh cloud-function/function.zip
```

---

### 8. Инициализация и применение Terraform

```bash
cd terraform
export YC_TOKEN=$(yc iam create-token)

terraform init
terraform validate
terraform plan
terraform apply -auto-approve
```

**Что создаст Terraform:**
- VPC-сеть `media-library-network` и подсеть `10.10.0.0/24`;
- security-группы:
  - `media-library-alb-sg` (вход 80 из интернета + healthchecks),
  - `media-library-vm-sg` (вход 80 из подсети `10.10.0.0/24` + healthchecks, SSH 22),
  - `media-library-pg-sg` (вход 6432 из подсети `10.10.0.0/24`);
- сервисные аккаунты `vm_sa`, `function_sa`, `trigger_sa` и статические S3-ключи;
- Managed PostgreSQL кластер `media-library-pg` (PostgreSQL 15, `s2.micro`, 16 ГБ SSD, 1 хост в `ru-central1-a`), пользователя `media_user` и базу `media_db`;
- бакет с публичным чтением и CORS, объекты `index.html`, `style.css`, `app.js`, `function.zip`, при наличии `poster1.jpg`/`poster2.jpg`;
- **две одинаково настроенные ВМ**: `media-library-vm` и `media-library-vm-2` (Ubuntu 24.04, 2 vCPU × 20%, 2 ГБ RAM, 10 ГБ SSD, preemptible), cloud-init ставит nginx, venv, `psycopg2-binary` и поднимает gunicorn с `DATABASE_URL`;
- ALB `media-library-alb` с target group `media-library-vm-target-group`, куда входят **оба** инстанса, и healthcheck `/health`;
- Cloud Function `media-library-thumbnail-handler` и триггер `media-library-poster-trigger` на `posters/`;
- API Gateway `media-proxy` с автоматической подстановкой IP ALB и пробросом `Cookie` и `Content-Type`;
- дашборд Monium `media-library-dashboard` с графиками RPS, времени ответа и ошибок 5xx.

> Создание Managed PostgreSQL и двух ВМ может занять 10–15 минут.

---

### 9. Получение адресов и параметров

```bash
terraform output api_gateway_url       # URL приложения через API Gateway (рекомендуется)
terraform output alb_url               # прямой адрес ALB
terraform output alb_public_ip
terraform output vm_public_ip          # SSH на первую ВМ
terraform output vm2_public_ip         # SSH на вторую ВМ
terraform output postgres_fqdn         # FQDN хоста PostgreSQL
terraform output target_group_name     # имя target group ALB
terraform output bucket_url
```

---

### 10. Проверка после деплоя

**1. Healthcheck через API Gateway:**
```bash
curl https://<api-gateway-domain>/health
# {"status":"ok"}
```

**2. Статус target-группы в консоли:**
Yandex Cloud → Application Load Balancer → Target groups → `media-library-vm-target-group` — должны быть **2 таргета в статусе HEALTHY**.

**3. Работа приложения:**
Откройте `api_gateway_url` в браузере → зарегистрируйтесь → создайте запись с постером → выберите область кадрирования → сохраните → через 4–6 секунд появится превью 300×300 с бейджем `SF 300x300`.

**4. Общая БД:**
Зарегистрируйте пользователя, обновите страницу несколько раз (ALB будет переключать ВМ). Пользователь и записи видны всегда — потому что обе ВМ ходят в одну Managed PostgreSQL.

**5. Проверка бакета:**
```bash
yc storage s3api list-objects --bucket <bucket_name> --prefix "posters/"
yc storage s3api list-objects --bucket <bucket_name> --prefix "crops/"
yc storage s3api list-objects --bucket <bucket_name> --prefix "thumbnails/"
yc storage s3api list-objects --bucket <bucket_name> --prefix "meta/"
```

**6. Проверка распределения нагрузки (опционально):**
```bash
ssh vmadmin@$(terraform output -raw vm_public_ip)  "sudo journalctl -u nginx -f"
ssh vmadmin@$(terraform output -raw vm2_public_ip) "sudo journalctl -u nginx -f"
```
Обновляйте страницу в браузере — запросы должны появляться то на одной, то на другой ВМ.

---

### 11. Если что-то пошло не так

- **`Error: one of 'token' or 'service_account_key_file' should be specified`** — не установлен `YC_TOKEN`. Выполните `export YC_TOKEN=$(yc iam create-token)`.
- **Ошибка аутентификации в `yc`** — повторите `yc init` или `yc login`.
- **`function returned an inconsistent result` (filesha256)** — не задавайте `sha_256` у `yandex_function`; сборка идёт через `null_resource.build_function`.
- **502 от API Gateway** — в спецификации старый IP ALB. Проверьте `terraform output alb_public_ip` и переapplyте конфигурацию.
- **401 на `/api/items`** — API Gateway не пробрасывает `Cookie`. Убедитесь, что в спецификации есть параметры `Cookie`, `Content-Type` и соответствующие `headers`.
- **Превью без бейджа `SF 300x300`** — в облаке старая функция. Пересоберите `function.zip` и примените Terraform с `-replace=yandex_storage_object.function_zip -replace=yandex_function.thumbnail_handler`.
- **Кадрирование не применяется** — на ВМ старый `app.py`. Пересоздайте ВМ (`terraform apply -replace=yandex_compute_instance.vm -replace=yandex_compute_instance.vm2 -auto-approve`).
- **`DATABASE_URL is not set` или ошибка подключения к PostgreSQL** — проверьте, что в `cloud-init` передан `database_url`, а security group `media-library-pg-sg` разрешает порт 6432 из `10.10.0.0/24`.
- **`init_db` падает при старте** — в `app.py` есть retry (10 попыток по 3 с), но если кластер PostgreSQL ещё долго инициализируется, перезапустите сервис на ВМ: `sudo systemctl restart media-backend`.

---

## Локальная разработка бэкенда

```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

export DATABASE_URL="postgresql://media_user:<password>@<pg_fqdn>:6432/media_db"
export BUCKET_NAME="<имя-бакета>"
export AWS_ACCESS_KEY_ID="<static-key>"
export AWS_SECRET_ACCESS_KEY="<static-secret>"
export SECRET_KEY="dev-secret"

python app.py
# http://127.0.0.1:5000/health
```

> Для локального запуска без PostgreSQL можно временно использовать локальный Postgres в Docker (`docker run -p 6432:5432 -e POSTGRES_PASSWORD=... -e POSTGRES_DB=media_db postgres:15`) и указать соответствующий `DATABASE_URL`.

---

## Мониторинг в Monium

### Метрики

ALB автоматически отправляет метрики в Monium:
- `load_balancer.requests_count_per_second` (RPS);
- `load_balancer.requests_latency_milliseconds` (время ответа);
- `load_balancer.requests_count_per_second` с фильтром по коду ответа (`5*` — ошибки 5xx).

### Дашборд

Дашборд `media-library-dashboard` создаётся автоматически через Terraform (`yandex_monitoring_dashboard.media_library`) с тремя графиками:
1. **Запросы (RPS)**
2. **Время ответа (ms)**
3. **Ошибки 5xx** (`code = "5*"`)

В запросах Monium обязательны `project = "folder__<folder_id>"` и `cluster = "default"`, иначе возникает `Chart building error`.

### Алерт и уведомление

Алерт настраивается вручную в Monium (Terraform-ресурса для алертов нет):
1. **Алерты и SLO → Способы уведомления → Создать** → Email (или Telegram/Push).
2. **Алерты → Создать алерт → Пользовательский**.
3. Запрос: `project = folder__<id>, cluster = default, service = __application-load-balancer__, name = load_balancer.requests_count_per_second, code = 5*`.
4. Условия: `Warning > 0`, `Alarm > 1`, окно `1m`–`5m`.
5. Привязать канал уведомлений.

> Если в строке канала отображается `Permission denied`, выдайте пользователю роль `monium.viewer` на каталог в IAM Yandex Cloud и убедитесь, что в настройках консоли подтверждён email и включена категория «Мониторинг».

### Тестовая проверка алерта и графика 5xx

Самый быстрый способ получить 5xx без долгого ожидания таймаутов — временно заставить nginx возвращать `503`:

```bash
ssh vmadmin@$(terraform output -raw vm_public_ip)
sudo cp /etc/nginx/sites-available/media-library /etc/nginx/sites-available/media-library.bak
sudo sed -i '/server_name _;/a \    return 503;' /etc/nginx/sites-available/media-library
sudo nginx -t && sudo systemctl reload nginx
```

Затем сделайте несколько запросов через API Gateway:
```bash
URL="$(terraform output -raw api_gateway_url)"
for i in {1..10}; do
  curl -s -o /dev/null -w "%{http_code}\n" --max-time 5 "${URL%/}/health"
done
```

Через 1–3 минуты на дашборде Monium появится всплеск на графике **«Ошибки 5xx»**, а алерт перейдёт в статус Alarm (и отправит уведомление, если настроен канал).

Восстановление:
```bash
sudo mv /etc/nginx/sites-available/media-library.bak /etc/nginx/sites-available/media-library
sudo nginx -t && sudo systemctl reload nginx
```

> Поскольку в target group две ВМ, для полного падения сервиса нужно сломать nginx на обеих ВМ; если сломана только одна — ALB переведёт её в UNHEALTHY и продолжит обслуживать трафик через вторую. Для теста 5xx можно остановить/сломать nginx на обеих ВМ или временно выключить обе.

---

## Уничтожение стенда

```bash
cd terraform
terraform destroy -auto-approve
```

> Бакет с `force_destroy = true` удаляется вместе с объектами.
> Managed PostgreSQL удаляется вместе с кластером.
> API Gateway и дашборд Monium, созданные Terraform, удаляются тоже.