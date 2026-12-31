# Silo's global tier (ENG-755, GC4): directory, status and fleet-control, outside every cell and holding no customer
# data (app/server/README, Global tier). Written and checked; nothing applied until GC8's approval.
#
#   terraform init -backend-config="bucket=<state bucket>" -backend-config="prefix=global"
#   terraform plan

terraform {
  required_version = ">= 1.5"
  required_providers {
    google = { source = "hashicorp/google", version = ">= 6.20, < 8.0" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  backend "gcs" {}
}

provider "google" {
  project = var.project_id
  region  = var.region
}

variable "project_id" {
  description = "The global tier's own project, apart from every cell's."
  type        = string
}

variable "region" {
  type    = string
  default = "europe-west2"
}

variable "server_image" {
  description = "The server image (GC1) by digest: europe-west2-docker.pkg.dev/<project>/silo/silo-server@sha256:…"
  type        = string
}

variable "hosts" {
  description = "Public hostnames of the global tier."
  type = object({
    directory = string
    fleet     = string
    status    = string
  })
  default = {
    directory = "directory.silohq.io"
    fleet     = "fleet.silohq.io"
    status    = "status.silohq.io"
  }
}

variable "cell_node_service_accounts" {
  description = "Each cell's GKE node account, which pulls Silo's images from this tier's registry."
  type        = list(string)
  default     = []
}

locals {
  name   = "silo-global"
  labels = { silo-tier = "global" }
  apis = [
    "artifactregistry.googleapis.com", "certificatemanager.googleapis.com", "cloudkms.googleapis.com", "compute.googleapis.com",
    "iam.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com", "servicenetworking.googleapis.com",
    "sqladmin.googleapis.com", "storage.googleapis.com", "vpcaccess.googleapis.com",
  ]
}

resource "google_project_service" "apis" {
  for_each           = toset(local.apis)
  service            = each.value
  disable_on_destroy = false
}

# ---- The release key: Ed25519 on HSM, never in a file. fleet-control signs through Cloud KMS (the Signer interface).

resource "google_kms_key_ring" "release" {
  name       = "${local.name}-release"
  location   = var.region
  depends_on = [google_project_service.apis]
}

resource "google_kms_crypto_key" "release" {
  name     = "release"
  key_ring = google_kms_key_ring.release.id
  purpose  = "ASYMMETRIC_SIGN"
  labels   = local.labels

  version_template {
    algorithm        = "EC_SIGN_ED25519"
    protection_level = "HSM"
  }

  lifecycle {
    prevent_destroy = true
  }
}

# The directory's key: a MAC over normalised emails, so the directory never holds one (KMS_DIRECTORY_KEY_URI).
# Cells hash with it too, so each cell's credential account is given sign and verify on it.
resource "google_kms_crypto_key" "directory" {
  name     = "directory-mac"
  key_ring = google_kms_key_ring.release.id
  purpose  = "MAC"
  labels   = local.labels

  version_template {
    algorithm        = "HMAC_SHA256"
    protection_level = "HSM"
  }

  lifecycle {
    prevent_destroy = true
  }
}

# ---- Images: one registry every cell pulls from, by digest (FLEET_IMAGE_REPOSITORY).

resource "google_artifact_registry_repository" "silo" {
  repository_id = "silo"
  location      = var.region
  format        = "DOCKER"
  labels        = local.labels

  docker_config {
    immutable_tags = true
  }

  depends_on = [google_project_service.apis]
}

resource "google_artifact_registry_repository_iam_member" "cells" {
  for_each   = toset(var.cell_node_service_accounts)
  repository = google_artifact_registry_repository.silo.name
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${each.value}"
}

# ---- Stores: fleet-control's artefacts (release documents, SBOMs, catalogue releases) and the published status page.

resource "google_storage_bucket" "artefacts" {
  name                        = "${var.project_id}-fleet-artefacts"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = local.labels

  versioning {
    enabled = true
  }
}

# The status page is static and script-free, hosted apart from every cell (operations doc, section 11).
resource "google_storage_bucket" "status" {
  name                        = "${var.project_id}-status"
  location                    = "EU"
  uniform_bucket_level_access = true
  labels                      = local.labels

  website {
    main_page_suffix = "index.html"
  }
}

resource "google_storage_bucket_iam_member" "status_public" {
  bucket = google_storage_bucket.status.name
  role   = "roles/storage.objectViewer"
  member = "allUsers"
}

# ---- The directory database (PG_DIRECTORY_URL): small, regional, private.

resource "google_compute_network" "global" {
  name                    = local.name
  auto_create_subnetworks = false
  depends_on              = [google_project_service.apis]
}

resource "google_compute_subnetwork" "global" {
  name                     = local.name
  network                  = google_compute_network.global.id
  region                   = var.region
  ip_cidr_range            = "10.110.0.0/24"
  private_ip_google_access = true
}

resource "google_compute_global_address" "services" {
  name          = "${local.name}-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 20
  network       = google_compute_network.global.id
}

resource "google_service_networking_connection" "services" {
  network                 = google_compute_network.global.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.services.name]
}

resource "google_sql_database_instance" "directory" {
  name                = "${local.name}-directory"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = true

  settings {
    edition           = "ENTERPRISE"
    tier              = "db-custom-2-8192"
    availability_type = "REGIONAL"
    disk_type         = "PD_SSD"
    disk_size         = 20
    disk_autoresize   = true
    user_labels       = local.labels

    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.global.id
      ssl_mode        = "ENCRYPTED_ONLY"
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7
    }
  }

  depends_on = [google_service_networking_connection.services]
}

resource "google_sql_database" "directory" {
  name     = "silo_directory"
  instance = google_sql_database_instance.directory.name
}

# One login each, as bootstrapLocal gives them: directory_writer, status_writer, fleet_writer group roles
# (src/db/bootstrap/directory.bootstrap.sql), made by its bootstrap with these passwords.
locals {
  logins = { directory = "svc_directory", status = "svc_status", fleet-control = "svc_fleet_control" }
}

resource "random_password" "login" {
  for_each = local.logins
  length   = 40
  special  = false
}

resource "google_secret_manager_secret" "db" {
  for_each  = local.logins
  secret_id = "${local.name}-db-${each.value}"
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "db" {
  for_each    = local.logins
  secret      = google_secret_manager_secret.db[each.key].id
  secret_data = "postgres://${each.value}:${random_password.login[each.key].result}@${google_sql_database_instance.directory.private_ip_address}:5432/${google_sql_database.directory.name}?sslmode=require"
}

# ---- The three services on Cloud Run, each its own account, reaching the database through the VPC.

resource "google_service_account" "service" {
  for_each     = local.logins
  account_id   = "${local.name}-${each.key}"
  display_name = "Silo global tier: ${each.key}"
}

resource "google_secret_manager_secret_iam_member" "db" {
  for_each  = local.logins
  secret_id = google_secret_manager_secret.db[each.key].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.service[each.key].email}"
}

resource "google_kms_crypto_key_iam_member" "fleet_signs" {
  crypto_key_id = google_kms_crypto_key.release.id
  role          = "roles/cloudkms.signerVerifier"
  member        = "serviceAccount:${google_service_account.service["fleet-control"].email}"
}

resource "google_kms_crypto_key_iam_member" "directory_mac" {
  crypto_key_id = google_kms_crypto_key.directory.id
  role          = "roles/cloudkms.signerVerifier"
  member        = "serviceAccount:${google_service_account.service["directory"].email}"
}

resource "google_storage_bucket_iam_member" "fleet_artefacts" {
  bucket = google_storage_bucket.artefacts.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.service["fleet-control"].email}"
}

resource "google_storage_bucket_iam_member" "status_publish" {
  bucket = google_storage_bucket.status.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.service["status"].email}"
}

locals {
  run = {
    directory = {
      env    = { DIRECTORY_PUBLIC_HOST = "0.0.0.0", DIRECTORY_PUBLIC_PORT = "8080", KMS_PROVIDER = "gcp_kms", KMS_DIRECTORY_KEY_URI = google_kms_crypto_key.directory.id }
      mounts = {}
    }
    status = {
      env    = { STATUS_PUBLISH_DIR = "/mnt/status" }
      mounts = { "/mnt/status" = google_storage_bucket.status.name }
    }
    fleet-control = {
      env = {
        FLEET_ROLE             = "control"
        FLEET_ARTEFACT_DIR     = "/mnt/artefacts"
        FLEET_IMAGE_REPOSITORY = "${var.region}-docker.pkg.dev/${var.project_id}/silo"
        FLEET_SIGNING_KMS_KEY  = "${google_kms_crypto_key.release.id}/cryptoKeyVersions/1"
      }
      mounts = { "/mnt/artefacts" = google_storage_bucket.artefacts.name }
    }
  }
}

resource "google_cloud_run_v2_service" "service" {
  for_each = local.run
  name     = "${local.name}-${each.key}"
  location = var.region
  ingress  = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  labels   = local.labels

  template {
    service_account = google_service_account.service[each.key].email

    scaling {
      min_instance_count = 1
      max_instance_count = 4
    }

    vpc_access {
      network_interfaces {
        network    = google_compute_network.global.id
        subnetwork = google_compute_subnetwork.global.id
      }
      egress = "PRIVATE_RANGES_ONLY"
    }

    containers {
      image = var.server_image

      env {
        name  = "SILO_SERVICE"
        value = each.key
      }
      env {
        name  = "SILO_ENV"
        value = "production"
      }
      env {
        name = "PG_DIRECTORY_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db[each.key].secret_id
            version = "latest"
          }
        }
      }
      dynamic "env" {
        for_each = each.value.env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "volume_mounts" {
        for_each = each.value.mounts
        content {
          name       = replace(trimprefix(volume_mounts.key, "/mnt/"), "/", "-")
          mount_path = volume_mounts.key
        }
      }
    }

    dynamic "volumes" {
      for_each = each.value.mounts
      content {
        name = replace(trimprefix(volumes.key, "/mnt/"), "/", "-")
        gcs {
          bucket    = volumes.value
          read_only = false
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.db]
}

output "release_key" {
  description = "fleet-control signs with this key version through Cloud KMS; cells verify with its public key."
  value       = "${google_kms_crypto_key.release.id}/cryptoKeyVersions/1"
}

output "directory_key_uri" {
  description = "KMS_DIRECTORY_KEY_URI for the directory and every cell's credential service."
  value       = google_kms_crypto_key.directory.id
}

output "image_repository" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/silo"
}
