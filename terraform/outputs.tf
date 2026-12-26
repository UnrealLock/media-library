output "alb_public_ip" {
  description = "Public IP of the ALB — открывайте http://<alb_public_ip>/"
  value       = yandex_alb_load_balancer.alb.listener[0].endpoint[0].address[0].external_ipv4_address[0].address
}

output "vm_public_ip" {
  description = "Public IP of the VM (SSH as vmadmin)"
  value       = yandex_compute_instance.vm.network_interface[0].nat_ip_address
}

output "bucket_url" {
  description = "Public URL of the Object Storage bucket"
  value       = local.bucket_url
}

output "function_name" {
  description = "Cloud Function name"
  value       = yandex_function.thumbnail_handler.name
}