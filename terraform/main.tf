terraform {
  required_version = ">= 1.5.0"
  required_providers {
    yandex = {
      source  = "yandex-cloud/yandex"
      version = ">= 0.259.0"
    }
    local = {
      source  = "hashicorp/local"
      version = ">= 2.4.0"
    }
    null = {
      source  = "hashicorp/null"
      version = ">= 3.2.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.5.0"
    }
  }
}

provider "yandex" {
  folder_id = var.folder_id
  zone      = var.zone
}

locals {
  bucket_url           = "https://storage.yandexcloud.net/${var.bucket_name}"
  ssh_public_key_clean = trimspace(replace(file(var.ssh_public_key_path), "\r\n", "\n"))
  app_py_base64        = base64encode(replace(file("${path.module}/../backend/app.py"), "\r\n", "\n"))
  index_html_rendered = replace(
    replace(file("${path.module}/../frontend/index.html"), "\r\n", "\n"),
    "__BUCKET_URL__",
    local.bucket_url
  )

  # PostgreSQL connection string
  pg_fqdn      = yandex_mdb_postgresql_cluster.media_db.host[0].fqdn
  database_url = "postgresql://media_user:${random_password.pg_password.result}@${local.pg_fqdn}:6432/media_db"
}

data "yandex_compute_image" "ubuntu" {
  family = "ubuntu-2404-lts"
}

resource "random_password" "flask_secret" {
  length  = 48
  special = false
}

resource "random_password" "pg_password" {
  length  = 24
  special = false
}

# ---------- VPC ----------

resource "yandex_vpc_network" "network" {
  name = "media-library-network"
}

resource "yandex_vpc_subnet" "subnet" {
  name           = "media-library-subnet"
  zone           = var.zone
  network_id     = yandex_vpc_network.network.id
  v4_cidr_blocks = ["10.10.0.0/24"]
}

resource "yandex_vpc_security_group" "alb_sg" {
  name       = "media-library-alb-sg"
  network_id = yandex_vpc_network.network.id

  ingress {
    protocol       = "TCP"
    description    = "HTTP from internet"
    port           = 80
    v4_cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    protocol       = "ANY"
    description    = "All egress"
    v4_cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "yandex_vpc_security_group" "vm_sg" {
  name       = "media-library-vm-sg"
  network_id = yandex_vpc_network.network.id

  ingress {
    protocol       = "TCP"
    description    = "HTTP from ALB subnet"
    port           = 80
    v4_cidr_blocks = ["10.10.0.0/24"]
  }

  ingress {
    protocol          = "TCP"
    description       = "Health checks from Yandex ALB"
    port              = 80
    predefined_target = "loadbalancer_healthchecks"
  }

  ingress {
    protocol       = "TCP"
    description    = "SSH port 22"
    port           = 22
    v4_cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    protocol       = "ANY"
    description    = "All egress"
    v4_cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "yandex_vpc_security_group" "pg_sg" {
  name       = "media-library-pg-sg"
  network_id = yandex_vpc_network.network.id

  ingress {
    protocol       = "TCP"
    description    = "PostgreSQL from VM subnet"
    port           = 6432
    v4_cidr_blocks = ["10.10.0.0/24"]
  }

  egress {
    protocol       = "ANY"
    description    = "All egress"
    v4_cidr_blocks = ["0.0.0.0/0"]
  }
}

# ---------- IAM ----------

resource "yandex_iam_service_account" "vm_sa" {
  name = "media-library-vm-sa"
}

resource "yandex_resourcemanager_folder_iam_member" "vm_sa_monitoring" {
  folder_id = var.folder_id
  role      = "monitoring.editor"
  member    = "serviceAccount:${yandex_iam_service_account.vm_sa.id}"
}

resource "yandex_resourcemanager_folder_iam_member" "vm_sa_storage" {
  folder_id = var.folder_id
  role      = "storage.editor"
  member    = "serviceAccount:${yandex_iam_service_account.vm_sa.id}"
}

resource "yandex_iam_service_account_static_access_key" "vm_sa_key" {
  service_account_id = yandex_iam_service_account.vm_sa.id
  description        = "Static key for VM backend to upload posters to Object Storage"
}

resource "yandex_iam_service_account" "function_sa" {
  name        = "media-library-function-sa"
  description = "SA for thumbnail Cloud Function"
}

resource "yandex_resourcemanager_folder_iam_member" "function_sa_storage" {
  folder_id = var.folder_id
  role      = "storage.editor"
  member    = "serviceAccount:${yandex_iam_service_account.function_sa.id}"
}

resource "yandex_iam_service_account_static_access_key" "function_sa_key" {
  service_account_id = yandex_iam_service_account.function_sa.id
  description        = "Static key for function S3 access"
}

resource "yandex_iam_service_account" "trigger_sa" {
  name        = "media-library-trigger-sa"
  description = "SA for Object Storage trigger"
}

resource "yandex_resourcemanager_folder_iam_member" "trigger_sa_invoker" {
  folder_id = var.folder_id
  role      = "serverless.functions.invoker"
  member    = "serviceAccount:${yandex_iam_service_account.trigger_sa.id}"
}

# ---------- Managed PostgreSQL ----------

resource "yandex_mdb_postgresql_cluster" "media_db" {
  name        = "media-library-pg"
  environment = "PRESTABLE"
  network_id  = yandex_vpc_network.network.id

  security_group_ids = [yandex_vpc_security_group.pg_sg.id]
  deletion_protection = false

  config {
    version = 15
    resources {
      resource_preset_id = "s2.micro"
      disk_type_id       = "network-ssd"
      disk_size          = 16
    }
  }

  host {
    zone      = var.zone
    subnet_id = yandex_vpc_subnet.subnet.id
  }
}

resource "yandex_mdb_postgresql_user" "media_user" {
  cluster_id = yandex_mdb_postgresql_cluster.media_db.id
  name       = "media_user"
  password   = random_password.pg_password.result
}

resource "yandex_mdb_postgresql_database" "media_db" {
  cluster_id = yandex_mdb_postgresql_cluster.media_db.id
  name       = "media_db"
  owner      = yandex_mdb_postgresql_user.media_user.name
}

# ---------- Object Storage ----------

resource "yandex_storage_bucket" "static" {
  bucket        = var.bucket_name
  folder_id     = var.folder_id
  force_destroy = true

  anonymous_access_flags {
    read = true
    list = false
  }

  cors_rule {
    allowed_origins = ["*"]
    allowed_methods = ["GET", "HEAD"]
    allowed_headers = ["*"]
    expose_headers  = ["ETag", "Content-Length", "Content-Type"]
    max_age_seconds = 3000
  }
}

resource "local_file" "index_html" {
  filename = "${path.module}/index.rendered.html"
  content  = local.index_html_rendered
}

resource "yandex_storage_object" "index" {
  bucket       = yandex_storage_bucket.static.id
  key          = "index.html"
  source       = local_file.index_html.filename
  content_type = "text/html; charset=utf-8"

  depends_on = [local_file.index_html]
}

resource "yandex_storage_object" "style_css" {
  bucket       = yandex_storage_bucket.static.id
  key          = "style.css"
  source       = "${path.module}/../frontend/style.css"
  content_type = "text/css; charset=utf-8"
}

resource "yandex_storage_object" "app_js" {
  bucket       = yandex_storage_bucket.static.id
  key          = "app.js"
  source       = "${path.module}/../frontend/app.js"
  content_type = "application/javascript; charset=utf-8"
}

resource "yandex_storage_object" "poster1" {
  count        = fileexists("${path.module}/../frontend/poster1.jpg") ? 1 : 0
  bucket       = yandex_storage_bucket.static.id
  key          = "poster1.jpg"
  source       = "${path.module}/../frontend/poster1.jpg"
  content_type = "image/jpeg"
}

resource "yandex_storage_object" "poster2" {
  count        = fileexists("${path.module}/../frontend/poster2.jpg") ? 1 : 0
  bucket       = yandex_storage_bucket.static.id
  key          = "poster2.jpg"
  source       = "${path.module}/../frontend/poster2.jpg"
  content_type = "image/jpeg"
}

resource "yandex_storage_object" "function_zip" {
  bucket       = yandex_storage_bucket.static.id
  key          = "function.zip"
  source       = "${path.module}/../cloud-function/function.zip"
  content_type = "application/zip"

  depends_on = [null_resource.build_function]
}

# ---------- Compute VMs (2 instances) ----------

resource "yandex_compute_instance" "vm" {
  name        = "media-library-vm"
  hostname    = "media-library-vm"
  platform_id = "standard-v3"
  zone        = var.zone

  resources {
    cores         = 2
    memory        = 2
    core_fraction = 20
  }

  boot_disk {
    initialize_params {
      image_id = data.yandex_compute_image.ubuntu.id
      size     = 10
      type     = "network-ssd"
    }
  }

  network_interface {
    subnet_id          = yandex_vpc_subnet.subnet.id
    nat                = true
    security_group_ids = [yandex_vpc_security_group.vm_sg.id]
  }

  metadata = {
    ssh-keys = "vmadmin:${local.ssh_public_key_clean}"
    user-data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
      ssh_public_key        = local.ssh_public_key_clean
      bucket_name           = var.bucket_name
      app_py_base64         = local.app_py_base64
      aws_access_key_id     = yandex_iam_service_account_static_access_key.vm_sa_key.access_key
      aws_secret_access_key = yandex_iam_service_account_static_access_key.vm_sa_key.secret_key
      flask_secret_key      = random_password.flask_secret.result
      database_url          = local.database_url
    })
  }

  service_account_id = yandex_iam_service_account.vm_sa.id

  scheduling_policy {
    preemptible = true
  }

  depends_on = [
    yandex_resourcemanager_folder_iam_member.vm_sa_storage,
    yandex_mdb_postgresql_database.media_db,
    yandex_mdb_postgresql_user.media_user,
  ]
}

resource "yandex_compute_instance" "vm2" {
  name        = "media-library-vm-2"
  hostname    = "media-library-vm-2"
  platform_id = "standard-v3"
  zone        = var.zone

  resources {
    cores         = 2
    memory        = 2
    core_fraction = 20
  }

  boot_disk {
    initialize_params {
      image_id = data.yandex_compute_image.ubuntu.id
      size     = 10
      type     = "network-ssd"
    }
  }

  network_interface {
    subnet_id          = yandex_vpc_subnet.subnet.id
    nat                = true
    security_group_ids = [yandex_vpc_security_group.vm_sg.id]
  }

  metadata = {
    ssh-keys = "vmadmin:${local.ssh_public_key_clean}"
    user-data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
      ssh_public_key        = local.ssh_public_key_clean
      bucket_name           = var.bucket_name
      app_py_base64         = local.app_py_base64
      aws_access_key_id     = yandex_iam_service_account_static_access_key.vm_sa_key.access_key
      aws_secret_access_key = yandex_iam_service_account_static_access_key.vm_sa_key.secret_key
      flask_secret_key      = random_password.flask_secret.result
      database_url          = local.database_url
    })
  }

  service_account_id = yandex_iam_service_account.vm_sa.id

  scheduling_policy {
    preemptible = true
  }

  depends_on = [
    yandex_resourcemanager_folder_iam_member.vm_sa_storage,
    yandex_mdb_postgresql_database.media_db,
    yandex_mdb_postgresql_user.media_user,
  ]
}

# ---------- ALB ----------

resource "yandex_alb_target_group" "vm_group" {
  name = "media-library-vm-target-group"

  target {
    subnet_id  = yandex_vpc_subnet.subnet.id
    ip_address = yandex_compute_instance.vm.network_interface[0].ip_address
  }

  target {
    subnet_id  = yandex_vpc_subnet.subnet.id
    ip_address = yandex_compute_instance.vm2.network_interface[0].ip_address
  }
}

resource "yandex_alb_backend_group" "vm_backend" {
  name = "media-library-backend-group"

  http_backend {
    name             = "vm-http-backend"
    weight           = 1
    port             = 80
    target_group_ids = [yandex_alb_target_group.vm_group.id]

    load_balancing_config {
      panic_threshold = 50
    }

    healthcheck {
      timeout             = "5s"
      interval            = "10s"
      healthy_threshold   = 3
      unhealthy_threshold = 3
      http_healthcheck {
        path = "/health"
      }
    }
  }
}

resource "yandex_alb_http_router" "router" {
  name = "media-library-router"
}

resource "yandex_alb_virtual_host" "vhost" {
  name           = "media-library-vhost"
  http_router_id = yandex_alb_http_router.router.id

  route {
    name = "all"
    http_route {
      http_route_action {
        backend_group_id = yandex_alb_backend_group.vm_backend.id
      }
    }
  }
}

resource "yandex_alb_load_balancer" "alb" {
  name               = "media-library-alb"
  description        = "ALB for media library"
  network_id         = yandex_vpc_network.network.id
  security_group_ids = [yandex_vpc_security_group.alb_sg.id]

  allocation_policy {
    location {
      zone_id   = var.zone
      subnet_id = yandex_vpc_subnet.subnet.id
    }
  }

  listener {
    name = "http-listener"

    endpoint {
      address {
        external_ipv4_address {
        }
      }
      ports = [80]
    }

    http {
      handler {
        http_router_id = yandex_alb_http_router.router.id
      }
    }
  }
}

# ---------- Serverless: сборка ZIP + функция + триггер ----------

resource "null_resource" "build_function" {
  triggers = {
    handler_hash = filemd5("${path.module}/../cloud-function/handler.py")
    req_hash     = filemd5("${path.module}/../cloud-function/requirements.txt")
    build_hash   = filemd5("${path.module}/../cloud-function/build.sh")
  }

  provisioner "local-exec" {
    working_dir = "${path.module}/../cloud-function"
    command     = "bash build.sh"
  }
}

resource "yandex_function" "thumbnail_handler" {
  name               = "media-library-thumbnail-handler"
  description        = "Generates square thumbnails and metadata for user posters"
  user_hash          = filesha256("${path.module}/../cloud-function/handler.py")
  runtime            = "python311"
  entrypoint         = "handler.handler"
  memory             = "256"
  execution_timeout  = "30"
  service_account_id = yandex_iam_service_account.function_sa.id

  environment = {
    BUCKET_NAME           = var.bucket_name
    AWS_ACCESS_KEY_ID     = yandex_iam_service_account_static_access_key.function_sa_key.access_key
    AWS_SECRET_ACCESS_KEY = yandex_iam_service_account_static_access_key.function_sa_key.secret_key
  }

  package {
    bucket_name = yandex_storage_bucket.static.id
    object_name = yandex_storage_object.function_zip.key
  }

  depends_on = [
    null_resource.build_function,
    yandex_storage_object.function_zip,
    yandex_resourcemanager_folder_iam_member.function_sa_storage,
  ]
}

resource "yandex_function_trigger" "poster_upload" {
  name        = "media-library-poster-trigger"
  description = "Trigger thumbnail function on user poster upload"

  object_storage {
    bucket_id    = yandex_storage_bucket.static.id
    prefix       = "posters/"
    create       = true
    batch_cutoff = "1"
    batch_size   = "1"
  }

  function {
    id                 = yandex_function.thumbnail_handler.id
    service_account_id = yandex_iam_service_account.trigger_sa.id
  }

  depends_on = [
    yandex_function.thumbnail_handler,
    yandex_resourcemanager_folder_iam_member.trigger_sa_invoker,
  ]
}

# ---------- API Gateway ----------

resource "yandex_api_gateway" "media_proxy" {
  name        = "media-proxy"
  description = "API Gateway for media library"
  folder_id   = var.folder_id

  spec = <<-EOF
    openapi: 3.0.0
    info:
      title: media-proxy
      version: 1.0.0
    paths:
      /:
        x-yc-apigateway-any-method:
          parameters:
            - name: Cookie
              in: header
              required: false
              schema:
                type: string
            - name: Content-Type
              in: header
              required: false
              schema:
                type: string
          x-yc-apigateway-integration:
            type: http
            url: http://${yandex_alb_load_balancer.alb.listener[0].endpoint[0].address[0].external_ipv4_address[0].address}
            headers:
              Cookie: '{Cookie}'
              Content-Type: '{Content-Type}'
      /{proxy+}:
        x-yc-apigateway-any-method:
          parameters:
            - name: proxy
              in: path
              required: false
              schema:
                type: string
            - name: Cookie
              in: header
              required: false
              schema:
                type: string
            - name: Content-Type
              in: header
              required: false
              schema:
                type: string
          x-yc-apigateway-integration:
            type: http
            url: http://${yandex_alb_load_balancer.alb.listener[0].endpoint[0].address[0].external_ipv4_address[0].address}/{proxy}
            headers:
              Cookie: '{Cookie}'
              Content-Type: '{Content-Type}'
  EOF
}

# ---------- Monium dashboard ----------

resource "yandex_monitoring_dashboard" "media_library" {
  name        = "media-library-dashboard"
  description = "ALB metrics: RPS, latency, 5xx"
  title       = "Media Library"
  folder_id   = var.folder_id

  widgets {
    text {
      text = "Media Library — ALB Metrics"
    }
    position {
      h = 1
      w = 12
      x = 0
      y = 0
    }
  }

  widgets {
    chart {
      title    = "Запросы (RPS)"
      chart_id = "rps"
      queries {
        target {
          query = "{project = \"folder__${var.folder_id}\", cluster = \"default\", service = \"__application-load-balancer__\", name = \"load_balancer.requests_count_per_second\"}"
        }
      }
    }
    position {
      h = 6
      w = 6
      x = 0
      y = 1
    }
  }

  widgets {
    chart {
      title    = "Время ответа (ms)"
      chart_id = "latency"
      queries {
        target {
          query = "{project = \"folder__${var.folder_id}\", cluster = \"default\", service = \"__application-load-balancer__\", name = \"load_balancer.requests_latency_milliseconds\"}"
        }
      }
    }
    position {
      h = 6
      w = 6
      x = 6
      y = 1
    }
  }

  widgets {
    chart {
      title    = "Ошибки 5xx"
      chart_id = "errors5xx"
      queries {
        target {
          query = "{project = \"folder__${var.folder_id}\", cluster = \"default\", service = \"__application-load-balancer__\", name = \"load_balancer.requests_count_per_second\", code = \"5*\"}"
        }
      }
    }
    position {
      h = 6
      w = 6
      x = 0
      y = 7
    }
  }
}