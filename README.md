# Media Library — Личная медиатека

Учебный проект: веб-приложение для ведения личной медиатеки (книги, фильмы, сериалы) с
CRUD-операциями, регистрацией пользователей, загрузкой постеров в Object Storage,
Serverless-обработкой превью, балансировщиком нагрузки и мониторингом в Yandex Cloud.

---

## Стек и версии

| Компонент | Технология | Версия |
|---|---|---|
| Backend | Python + Flask + Gunicorn | Python 3.11, Flask 3.0.3, Gunicorn 22.0.0 |
| БД | SQLite | 3 (встроена в Python) |
| Frontend | Vanilla JS + HTML + CSS | — |
| Serverless | Yandex Cloud Functions (Python 3.11) | runtime `python311`, Pillow 10.4.0 |
| Хранилище | Yandex Object Storage (S3-совместимое) | — |
| Инфраструктура | Terraform | ≥ 1.5.0, провайдер `yandex-cloud/yandex` ≥ 0.259.0 |
| Балансировщик | Yandex Application Load Balancer (ALB) | — |
| Сеть | Yandex VPC | — |
| Мониторинг | Yandex Monium | — |

---

## Структура проекта

```
media-library/
├── backend/
│   ├── app.py                 # Flask-приложение (CRUD + auth + upload)
│   ├── requirements.txt       # Python-зависимости
│   └── Dockerfile             # (опционально, для локального запуска в контейнере)
├── frontend/
│   ├── index.html             # Шаблон с плейсхолдером __BUCKET_URL__
│   ├── app.js                 # Логика: auth, CRUD, загрузка постеров, отрисовка
│   ├── style.css              # Стили
│   ├── poster1.jpg, poster2.jpg  # Legacy-постеры (кладутся в корень бакета)
├── cloud-function/
│   ├── handler.py             # Serverless-функция: квадратное превью 300×300 + meta.json
│   ├── requirements.txt       # boto3, Pillow
│   └── build.sh               # Сборка function.zip (Linux x86_64, Python 3.11)
├── terraform/
│   ├── main.tf                # VPC, IAM, ВМ, бакет, ALB, функция, триггер, CORS
│   ├── variables.tf           # Входные переменные
│   ├── terraform.tfvars       # Значения переменных (не коммитится!)
│   ├── outputs.tf             # Выходные значения
│   └── cloud-init.yaml.tftpl  # Шаблон cloud-init для ВМ (nginx + gunicorn + Flask)
├── .gitignore
└── README.md
```

---

## Требования к окружению

- **Terraform** ≥ 1.5.0
- **Yandex Cloud CLI** (`yc`) — для `yc login` и получения IAM-токена
  (Terraform использует его автоматически)
- **Аккаунт Yandex Cloud** с активным платёжным аккаунтом и созданным folder
- **SSH-ключ** (публичная часть) — путь указывается в `terraform.tfvars`
- **Python 3.11** — только для локальной разработки бэкенда
- **bash**, **zip** — для сборки `function.zip`

Проверка Terraform:

```bash
terraform version
```

Проверка Yandex Cloud CLI:

```bash
yc version
yc config list
```

---

## Развёртывание в Yandex Cloud

### 1. Подготовка

```bash
# Авторизация в Yandex Cloud
yc login
yc config set folder-id <your-folder-id>

# Сгенерировать SSH-ключ, если ещё нет
ssh-keygen -t ed25519 -f ~/.ssh/media-library-key -C "media-library"
```

### 2. Настройка переменных

Создай `terraform/terraform.tfvars` (не коммитится в git):

```hcl
folder_id           = "b1gxxxxxxxxxxxxxxxxx"
zone                = "ru-central1-a"
ssh_public_key_path = "/home/<user>/.ssh/media-library-key.pub"
bucket_name         = "media-library-<уникальный-суффикс>"
```

> **Имя бакета должно быть глобально уникальным** — добавь к имени случайный суффикс.

### 3. Применение

```bash
cd terraform
terraform init
terraform validate
terraform plan
terraform apply -auto-approve
```

Terraform создаст:
- VPC-сеть `media-library-network` и подсеть `10.10.0.0/24`;
- Две security-группы: для ALB (входящий HTTP 80) и для ВМ (HTTP только из подсети ALB + SSH);
- IAM-сервисные аккаунты (`vm_sa`, `function_sa`, `trigger_sa`) с ролями;
- Object Storage бакет с публичным чтением и CORS;
- ВМ `media-library-vm` (Ubuntu 24.04, 2 vCPU × 20%, 2 ГБ RAM, 10 ГБ SSD, preemptible);
- ALB с target-группой и HTTP-роутером;
- Cloud Function `media-library-thumbnail-handler` и триггер на `posters/`.

### 4. Открыть приложение

```bash
terraform output alb_url
# http://<alb-public-ip>/
```

Первый ответ может занять ~30 секунд, пока ВМ полностью инициализируется
(cloud-init ставит пакеты, поднимает gunicorn и nginx).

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

> Для локальной загрузки постеров нужны рабочие ключи статического доступа к бакету.
> Если их нет — можно отключить загрузку, закомментировав вызов `get_s3_client()` в `/api/upload-poster`.

---

## Пересборка Serverless-функции

После изменения `cloud-function/handler.py`:

```bash
cd cloud-function
bash build.sh
```

Terraform сам пересоберёт `function.zip` при следующем `apply` (через
`null_resource.build_function`), потому что триггеры завязаны на хеши файлов.

---

## Уничтожение стенда

```bash
cd terraform
terraform destroy -auto-approve
```

Бакет с `force_destroy = true` — все объекты удалятся автоматически.
Если ВМ защищена от удаления в консоли — сними защиту вручную.

---

## Что показать на защите (чек-лист по требованиям)

### 01. CRUD

- Открыть `terraform output alb_url`.
- Зарегистрироваться → войти.
- **Create**: добавить запись с постером → она появилась в каталоге.
- **Read**: нажать «Изменить» — форма заполнена текущими данными.
- **Update**: поменять одно поле (например, рейтинг) → сохранить → карточка обновилась.
- **Delete**: нажать «Удалить» → запись исчезла, после перезагрузки страницы не появилась.
- **Персистентность**: перезагрузить страницу — записи на месте (SQLite в `/opt/media-backend/data/media.db`).

### 02. Стек и запуск

- Показать `requirements.txt` (backend + cloud-function) и раздел README «Стек и версии».
- Показать команды `terraform init / plan / apply` — этого достаточно для воспроизведения с нуля.

### 03. Статика в Object Storage

- В DevTools → Network показать запросы:
  - `index.html` (выдаётся через nginx-прокси из бакета при заходе на `/`);
  - `style.css` → `storage.yandexcloud.net/media-library-.../style.css`, MIME `text/css`;
  - `app.js` → `storage.yandexcloud.net/media-library-.../app.js`, MIME `application/javascript`;
  - постер пользователя → `storage.yandexcloud.net/media-library-.../posters/<uid>/<uuid>.jpg`, MIME `image/jpeg`.
- В консоли Object Storage открыть бакет и показать объекты `style.css`, `app.js`, `index.html`, `posters/...` с корректными Content-Type.

### 04. ALB

- Открыть `terraform output alb_url` — приложение работает.
- В консоли ALB → Target group `media-library-vm-target-group` → статус **HEALTHY**.
- Показать healthcheck: `curl http://<alb-ip>/health` → `{"status":"ok"}`.
- В логах ALB / метриках видно распределение запросов.

### 05. Terraform

- `terraform validate` — без ошибок.
- `terraform plan` — «No changes» после применения.
- В репозитории нет `terraform.tfvars`, `*.tfstate*`, `.terraform/` — показать `.gitignore`.
- Показать `main.tf`: провайдеры, переменные через `var.*`, секреты через `random_password` (не в репо), ключи S3-доступа создаются провайдером, а не хардкодятся.

### 06. VPC

- Показать подсеть `media-library-subnet` (`10.10.0.0/24`).
- Показать две security-группы:
  - **`media-library-alb-sg`**: ingress 80 из `0.0.0.0/0` + healthchecks; egress всё.
  - **`media-library-vm-sg`**: ingress 80 только из `10.10.0.0/24` + healthchecks; ingress 22 из `0.0.0.0/0` (SSH для отладки); egress всё.
- Объяснить маршрут запроса: клиент → `ALB public IP:80` → security group ALB → target group → ВМ `10.10.0.x:80` → nginx → gunicorn `127.0.0.1:5000`.
- Ресурсы, недоступные напрямую из интернета: gunicorn (только loopback), SQLite (файл в ВМ), сама ВМ без ALB (порт 80 закрыт снаружи, кроме SSH).

### 07. Serverless

- Загрузить постер через форму → в Object Storage появляется:
  - `posters/<uid>/<uuid>.jpg` — оригинал;
  - `thumbnails/<uid>/<uuid>.jpg` — квадратное превью 300×300 (обрезка по центру);
  - `meta/<uid>/<uuid>.json` — метаданные обработки.
- В карточке записи нажать «Проверить превью» → статус меняется на `Serverless: processed`, в правом `.poster-box` появляется квадратное превью с плашкой «превью», в левом — оригинал с плашкой «оригинал».
- Показать в консоли Cloud Function логи: `{"processed": "posters/1/abc.jpg", "thumb": "thumbnails/1/abc.jpg", ...}`.
- Показать триггер `media-library-poster-trigger` в консоли: prefix `posters/`, create=true.

### 08. Monium

- Открыть дашборд в Monium с метриками: RPS к `/api/items`, время ответа, количество 5xx.
- Показать алерт на 5xx: если сымитировать ошибку (например, временно остановить gunicorn `systemctl stop media-backend`), через несколько минут придёт уведомление.

---

## Полезные команды

```bash
# Логи бэкенда на ВМ
ssh vmadmin@$(terraform output -raw vm_public_ip) 'journalctl -u media-backend -n 50 --no-pager'

# Логи nginx
ssh vmadmin@$(terraform output -raw vm_public_ip) 'sudo journalctl -u nginx -n 50 --no-pager'

# Содержимое SQLite
ssh vmadmin@$(terraform output -raw vm_public_ip) 'sqlite3 /opt/media-backend/data/media.db "SELECT id, user_id, title FROM items;"'

# Список объектов в бакете
yc storage s3api list-objects --bucket $(terraform output -raw bucket_url | awk -F/ '{print $NF}')

# Логи Cloud Function
yc serverless function logs media-library-thumbnail-handler --since 1h
```

---

## Известные ограничения (для учебного проекта)

- SQLite в файле — не для продакшена; но полностью закрывает требование «данные сохраняются между запросами».
- CORS на бакете открыт на `*` — для учебного стенда; в проде ограничить доменом ALB.
- `ssh_public_key_path` и `terraform.tfvars` не должны попадать в git.
- Legacy-постеры `poster1.jpg` / `poster2.jpg` кладутся в корень бакета для совместимости; новые постеры идут строго в `posters/<uid>/`.