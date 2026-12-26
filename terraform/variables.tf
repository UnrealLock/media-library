variable "folder_id" {
  description = "Yandex Cloud folder ID"
  type        = string
}

variable "zone" {
  description = "Availability zone"
  type        = string
  default     = "ru-central1-a"
}

variable "ssh_public_key_path" {
  description = "Path to SSH public key (e.g. ~/.ssh/id_ed25519.pub)"
  type        = string
}

variable "bucket_name" {
  description = "Globally unique Object Storage bucket name"
  type        = string
  default     = "media-library-demo-2025"
}