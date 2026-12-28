# Media Library — Личная медиатека

Учебный проект: веб-приложение для ведения личной медиатеки (книги, фильмы, сериалы) с
CRUD-операциями, регистрацией пользователей, загрузкой постеров в Object Storage,
Serverless-обработкой превью (кадрирование и генерация 300×300), балансировщиком нагрузки,
API Gateway и мониторингом в Yandex Cloud.

---

## Архитектура и потоки запросов

```text
Клиент (браузер)
    │  HTTPS
    ▼
Yandex API Gateway (media-proxy)
    │  HTTP-проксирование (проброс Cookie и Content-Type)
    ▼
Yandex Application Load Balancer (ALB)
    │  healthcheck GET /health
    ▼
ВМ media-library-vm (Ubuntu 24.04, 10.10.0.x)
    ├── nginx :80
    │     ├── /             → проксирует index.html из Object Storage
    │     ├── /api/*        → проксирует в gunicorn 127.0.0.1:5000
    │     └── /health       → проксирует в gunicorn
    └── gunicorn (Flask) :5000
          ├── SQLite (/opt/media-backend/data/media.db) — пользователи и записи
          ├── Yandex Object Storage:
          │     ├── posters/<uid>/<uuid>.<ext>      — оригиналы постеров
          │     ├── crops/<uid>/<uuid>.json         — координаты кадрирования
          │     ├── thumbnails/<uid>/<uuid>.jpg     — превью 300×300
          │     └── meta/<uid>/<uuid>.json          — метаданные обработки
          └── Yandex Cloud Function (триггер на posters/)
                └── вырезает выбранную область, масштабирует в 300×300, рисует бейдж SF 300x300
```

**Путь пользовательского запроса:**
1. Браузер обращается к API Gateway по HTTPS.
2. API Gateway проксирует запрос на публичный IP ALB.
3. ALB проверяет здоровье бэкенда по `/health` и направляет трафик в target-группу (ВМ).
4. nginx на ВМ отдаёт `index.html` из бакета (через прокси на `storage.yandexcloud.net`) либо передаёт `/api/*` в gunicorn.
5. Flask валидирует сессию (cookie), работает с SQLite и Object Storage.
6. При загрузке постера в `posters/` срабатывает триггер Object Storage → Cloud Function, которая читает `crops/...json`, вырезает выделенную область, создаёт квадратное превью 300×300 с бейджем `SF 300x300` и сохраняет его в `thumbnails/`.

---

## Стек и версии

| Компонент | Технология | Версия |
|---|---|---|
| Backend | Python + Flask + Gunicorn | Python 3.11, Flask 3.0.3, Werkzeug 3.0.3, Gunicorn 22.0.0 |
| БД | SQLite | 3 (встроена в Python) |
| Frontend | Vanilla JS + HTML + CSS | — |
| Serverless | Yandex Cloud Functions | runtime `python311`, Pillow 10.4.0, boto3 1.34.144 |
| Хранилище | Yandex Object Storage (S3) | — |
| Инфраструктура | Terraform | ≥ 1.5.0, провайдер `yandex-cloud/yandex` ≥ 0.259.0 |
| Балансировщик | Yandex Application Load Balancer (ALB) | — |
| API Gateway | Yandex API Gateway | OpenAPI 3.0 (HTTP-интеграция) |
| Сеть | Yandex VPC | — |
| Мониторинг | Yandex Monium | — |

---

## Структура проекта

```text
media-library/
├── backend/
│   ├── app.py                 # Flask: auth, CRUD, upload-poster, check-thumb
│   ├── requirements.txt
│   └── Dockerfile             # опционально для локального запуска
├── frontend/
│   ├── index.html             # шаблон с __BUCKET_URL__, модалка кадрирования
│   ├── app.js                 # auth, CRUD, кроппер, превью
│   ├── style.css
│   └── poster1.jpg, poster2.jpg
├── cloud-function/
│   ├── handler.py             # вырезает crop, делает 300×300, рисует SF 300x300
│   ├── requirements.txt
│   └── build.sh               # сборка function.zip
├── terraform/
│   ├── main.tf                # VPC, IAM, ВМ, бакет, ALB, функция, API Gateway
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
- Зарегистрированный аккаунт в Yandex Cloud.
- Созданный каталог (folder) в консоли Yandex Cloud.
- Достаточно прав, чтобы создавать сервисные аккаунты, IAM-ключи, VPC, ВМ, бакет, ALB, Cloud Functions и API Gateway (роль `editor` или `admin` на каталог).

**Установленные инструменты:**
- **Git** — для клонирования репозитория.
- **Terraform** ≥ 1.5.0.
- **Yandex Cloud CLI (`yc`)** — для авторизации и получения IAM-токена.
- **Python 3.11+** и **pip** — для сборки Serverless-функции (`cloud-function/build.sh`).
- **bash** и **zip** — для упаковки `function.zip`.
- **ssh-keygen** (входит в OpenSSH) — для генерации SSH-ключа к ВМ.

> Инструкции ниже даны для Linux, macOS и Windows через WSL. Если используете Windows без WSL, установите те же инструменты через winget/официальные установщики, а команды выполняйте в PowerShell с поправкой на синтаксис.

---

### 2. Установка инструментов

#### Git

Ubuntu/Debian/WSL:
```bash
sudo apt update
sudo apt install -y git
```

macOS (через Homebrew):
```bash
brew install git
```

Проверка:
```bash
git --version
```

#### Terraform

Ubuntu/Debian/WSL (официальный репозиторий HashiCorp):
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

Проверка:
```bash
terraform version
```
Должна быть версия **1.5.0 или выше**.

#### Yandex Cloud CLI (`yc`)

Linux / macOS / WSL:
```bash
curl -sSL https://storage.yandexcloud.net/yandexcloud-yc/install.sh | bash
```

После установки перезапустите терминал (или выполните `source ~/.bashrc`) и проверьте:
```bash
yc version
```

#### Python 3.11+, pip, zip

Ubuntu/Debian/WSL:
```bash
sudo apt update
sudo apt install -y python3 python3-pip python3-venv zip
python3 --version   # должно быть 3.11 или выше
```

> Если в системе Python ниже 3.11, `cloud-function/build.sh` всё равно умеет скачивать wheels под `--python-version 3.11`, но наличие `pip` и `zip` обязательно.

---

### 3. Первичная настройка Yandex Cloud CLI

Если `yc` ещё не настроен, выполните пошагово:

```bash
yc init
```

CLI задаст вопросы:
1. **Выберите способ авторизации** — обычно `OAuth token` (откроется браузер для входа в Yandex-аккаунт) или вход через федерацию, если она настроена.
2. **Выберите облако (cloud)** — из списка ваших облаков.
3. **Выберите каталог (folder)** — каталог, в котором будет разворачиваться проект.
4. **Выберите зону доступности по умолчанию** — укажите `ru-central1-a` (совпадает с `zone` в `terraform.tfvars`).

Проверьте, что настройки применились:
```bash
yc config list
```

Вы должны увидеть `cloud-id`, `folder-id`, `default-zone`. Если нужно поменять каталог позже:
```bash
yc config set folder-id <новый-folder-id>
```

Получите ID каталога — он понадобится в `terraform.tfvars`:
```bash
yc config get folder-id
```

Получите временный IAM-токен для Terraform (действует ~12 часов):
```bash
export YC_TOKEN=$(yc iam create-token)
```

> Terraform-провайдер `yandex` автоматически подхватывает переменную окружения `YC_TOKEN`. Если токен истечёт во время долгой работы, обновите его той же командой `export YC_TOKEN=$(yc iam create-token)`.

---

### 4. Подготовка SSH-ключа

Если SSH-ключа ещё нет:
```bash
mkdir -p ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/media-library-key -C "media-library"
```

Появится два файла:
- `~/.ssh/media-library-key` — приватный (никуда не копировать и не коммитить);
- `~/.ssh/media-library-key.pub` — публичный (путь к нему указывается в `terraform.tfvars`).

Проверьте:
```bash
cat ~/.ssh/media-library-key.pub
```

---

### 5. Клонирование репозитория

```bash
git clone <url-репозитория>
cd media-library
```

Убедитесь, что в репозитории нет секретов и файлов состояния:
```bash
ls -la terraform/
# не должно быть terraform.tfvars, *.tfstate, .terraform/
```

Файл `terraform/.terraform.lock.hcl` **должен быть в репозитории** — он фиксирует версии провайдеров.

---

### 6. Переменные Terraform

Создайте `terraform/terraform.tfvars` (он в `.gitignore`, в репозиторий не попадёт):

```hcl
folder_id           = "b1gxxxxxxxxxxxxxxxxx"
zone                = "ru-central1-a"
ssh_public_key_path = "/home/<user>/.ssh/media-library-key.pub"
bucket_name         = "media-library-<уникальный-суффикс>"
```

Где:
- `folder_id` — вывод `yc config get folder-id`;
- `ssh_public_key_path` — абсолютный путь к `.pub`-файлу (в WSL это может быть `/home/<user>/.ssh/...`, а не `/mnt/c/...`);
- `bucket_name` — глобально уникальное имя бакета (только строчные латинские буквы, цифры и дефисы, 3–63 символа).

> Не коммитьте `terraform.tfvars`: там путь к ключу и ID каталога.

---

### 7. Сборка Serverless-функции

```bash
cd cloud-function
bash build.sh
cd ..
```

Скрипт:
- установит `boto3==1.34.144` и `Pillow==10.4.0` под платформу `manylinux2014_x86_64`, Python 3.11;
- скопирует `handler.py`;
- очистит лишние файлы;
- упакует `function.zip`.

Проверьте, что архив создан:
```bash
ls -lh cloud-function/function.zip
```

> Если `build.sh` ругается на отсутствие `pip` или `zip` — вернитесь к шагу 2.

---

### 8. Инициализация и применение Terraform

```bash
cd terraform
export YC_TOKEN=$(yc iam create-token)   # обновите токен, если прошло >12 часов

terraform init
terraform validate
terraform plan
terraform apply -auto-approve
```

**Что создаст Terraform:**
- VPC-сеть `media-library-network` и подсеть `10.10.0.0/24`;
- security-группы `media-library-alb-sg` (вход 80 из интернета) и `media-library-vm-sg` (вход 80 только из подсети ALB + healthchecks, SSH 22);
- сервисные аккаунты `vm_sa`, `function_sa`, `trigger_sa` и статические S3-ключи для них;
- IAM-роли: `monitoring.editor`, `storage.editor`, `serverless.functions.invoker`;
- бакет с публичным чтением (`anonymous_access_flags.read = true`) и CORS;
- объекты в бакете: `index.html` (отрендеренный), `style.css`, `app.js`, `function.zip`, постеры `poster1.jpg`, `poster2.jpg` (если лежат в `frontend/`);
- ВМ `media-library-vm` (Ubuntu 24.04, 2 vCPU × 20%, 2 ГБ RAM, 10 ГБ SSD, preemptible), cloud-init разворачивает nginx + gunicorn + Flask;
- ALB `media-library-alb` с target-группой и healthcheck на `/health`;
- Cloud Function `media-library-thumbnail-handler` и триггер `media-library-poster-trigger` на `posters/`;
- API Gateway `media-proxy`, если соответствующий ресурс добавлен в `main.tf` (IP ALB подставляется автоматически).

Процесс может занять 5–10 минут (дольше всего создаются ВМ и ALB).

---

### 9. Получение адресов

```bash
terraform output api_gateway_url     # URL приложения через API Gateway (рекомендуется для доступа)
terraform output alb_url             # прямой адрес ALB
terraform output alb_public_ip
terraform output vm_public_ip        # для SSH
terraform output bucket_url
```

> Если ресурс `yandex_api_gateway` ещё не добавлен в `main.tf`, используйте URL API Gateway, созданный вручную, и убедитесь, что в его спецификации указан актуальный `alb_public_ip`.

---

### 10. Проверка после деплоя

**1. Healthcheck через API Gateway:**
```bash
curl https://<api-gateway-domain>/health
# {"status":"ok"}
```

**2. Healthcheck через ALB напрямую (если доступен из вашей сети):**
```bash
curl $(terraform output -raw alb_url)health
```

**3. Статус target-группы в консоли:**
Yandex Cloud → Application Load Balancer → Target groups → `media-library-vm-target-group` → статус **HEALTHY**.

**4. Открытие приложения:**
Откройте URL API Gateway в браузере → зарегистрируйтесь → создайте запись с постером → выберите область кадрирования → сохраните → через 4–6 секунд появится превью 300×300 с бейджем `SF 300x300`.

**5. Проверка бакета:**
```bash
yc storage s3api list-objects --bucket <bucket_name> --prefix "posters/"
yc storage s3api list-objects --bucket <bucket_name> --prefix "crops/"
yc storage s3api list-objects --bucket <bucket_name> --prefix "thumbnails/"
yc storage s3api list-objects --bucket <bucket_name> --prefix "meta/"
```

---

### 11. Если что-то пошло не так

- **`Error: one of 'token' or 'service_account_key_file' should be specified`** — не установлен `YC_TOKEN`. Выполните `export YC_TOKEN=$(yc iam create-token)` и повторите.
- **Ошибка аутентификации в `yc`** — повторите `yc init` или `yc login`.
- **`function returned an inconsistent result` (filesha256)** — не используйте `filesha256` для `function.zip` на этапе `plan`; в текущей конфигурации `sha_256` в `yandex_function` не задаётся, а сборка выполняется через `null_resource.build_function`.
- **502 от API Gateway** — в спецификации указан старый IP ALB. Сравните с `terraform output alb_public_ip` и обновите (или добавьте API Gateway в Terraform).
- **401 на `/api/items`** — API Gateway не пробрасывает `Cookie`. В спецификации должны быть параметры `Cookie` и `Content-Type` и соответствующие `headers` в `x-yc-apigateway-integration`.
- **Превью без бейджа `SF 300x300`** — в облаке старая функция. Пересоберите `function.zip` (`bash build.sh`) и примените Terraform с `-replace=yandex_storage_object.function_zip -replace=yandex_function.thumbnail_handler`.
- **Кадрирование не применяется** — на ВМ старый `app.py` (не сохраняет `crops/...json`). Обновите ВМ: `terraform apply -replace=yandex_compute_instance.vm -auto-approve`.

---

## Локальная разработка бэкенда

```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

export BUCKET_NAME="<имя-бакета>"
export AWS_ACCESS_KEY_ID="<static-key>"
export AWS_SECRET_ACCESS_KEY="<static-secret>"
export SECRET_KEY="dev-secret"

python app.py
# http://127.0.0.1:5000/health
```

---

## Мониторинг в Monium

### Метрики

ALB автоматически отправляет метрики в Monium:
- `load_balancer.requests_count_per_second` (RPS);
- `load_balancer.requests_latency_milliseconds` (время ответа);
- `load_balancer.requests_count_per_second` с фильтром по коду ответа (`5*` — ошибки 5xx).

### Дашборд

В Monium → Дашборды → Создать:
1. График «Запросы»: метрика `load_balancer.requests_count_per_second`.
2. График «Время ответа»: метрика `load_balancer.requests_latency_milliseconds` (avg, p95).
3. График «Ошибки 5xx»: `load_balancer.requests_count_per_second`, фильтр `code="5*"`.

### Алерт и уведомление

1. «Алерты и SLO» → «Способы уведомления» → Создать → Email (аккаунт Yandex Cloud).
2. «Алерты» → «Создать алерт» → «Пользовательский».
3. Условие: метрика `load_balancer.requests_count_per_second`, фильтр `code="5*"`, агрегация `sum`, порог `> 0` за `5m`.
4. Severity: Critical. Привязать канал уведомлений.

### Тестовая проверка алерта

```bash
ssh vmadmin@$(terraform output -raw vm_public_ip)
sudo systemctl stop media-backend
# Через несколько запросов к /api/items ALB вернёт 502/503 — алерт сработает.
sudo systemctl start media-backend
```

После этого требование по мониторингу выполнено: дашборд показывает запросы, задержку и 5xx, алерт приходит на почту.

---

## Уничтожение стенда

```bash
cd terraform
terraform destroy -auto-approve
```

> Бакет с `force_destroy = true` удаляется вместе с объектами.
> API Gateway, если он описан в Terraform, удаляется тоже; если создан вручную — остаётся.
