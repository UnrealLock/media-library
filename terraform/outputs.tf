output "alb_public_ip" {
  description = "Public IP of the ALB — открывайте http://<alb_public_ip>/"
  value       = yandex_alb_load_balancer.alb.listener[0].endpoint[0].address[0].external_ipv4_address[0].address
}

output "alb_url" {
  description = "Готовый URL приложения через балансировщик"
  value       = "http://${yandex_alb_load_balancer.alb.listener[0].endpoint[0].address[0].external_ipv4_address[0].address}/"
}

output "vm_public_ip" {
  description = "Public IP of the VM (SSH as vmadmin)"
  value       = yandex_compute_instance.vm.network_interface[0].nat_ip_address
}

output "bucket_url" {
  description = "Public URL of the Object Storage bucket"
  value       = local.bucket_url
}

output "bucket_posters_prefix" {
  description = "Префикс в бакете, куда складываются постеры пользователей"
  value       = "${local.bucket_url}/posters/"
}

output "bucket_thumbnails_prefix" {
  description = "Префикс в бакете, куда Serverless-функция складывает превью"
  value       = "${local.bucket_url}/thumbnails/"
}

output "function_name" {
  description = "Cloud Function name"
  value       = yandex_function.thumbnail_handler.name
}

output "function_trigger_name" {
  description = "Имя триггера Object Storage → Cloud Function"
  value       = yandex_function_trigger.poster_upload.name
}

output "api_gateway_url" {
  description = "URL приложения через API Gateway"
  value       = "https://${yandex_api_gateway.media_proxy.domain}"
}