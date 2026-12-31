# Keys. The credential service never creates keys (infra/kms.infra.ts): it checks at start that every key
# it may use exists. The key-encryption key is registered once with
#   node src/db/scripts/provision.script.ts kms --provider gcp_kms --key-uri <output kek_uri>
# Key rings cannot be deleted; a destroyed cell leaves them, with their versions destroyed.

resource "google_kms_key_ring" "cell" {
  name       = "${local.name}-cell"
  location   = var.region
  depends_on = [google_project_service.apis]
}

# Wraps every data key (spec 8.4, 61): Cloud KMS at HSM protection, rotated every 90 days.
resource "google_kms_crypto_key" "kek" {
  name            = "kek"
  key_ring        = google_kms_key_ring.cell.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "7776000s"
  labels          = local.labels

  version_template {
    algorithm        = "GOOGLE_SYMMETRIC_ENCRYPTION"
    protection_level = "HSM"
  }

  lifecycle {
    prevent_destroy = true
  }
}

# What another cell seals a moved organisation to (spec 6.4; KMS_IMPORT_KEY_URI names version 1).
resource "google_kms_crypto_key" "import" {
  name     = "import"
  key_ring = google_kms_key_ring.cell.id
  purpose  = "ASYMMETRIC_DECRYPT"
  labels   = local.labels

  version_template {
    algorithm        = "RSA_DECRYPT_OAEP_3072_SHA256"
    protection_level = "HSM"
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Customer-managed keys for the stores Google runs.
resource "google_kms_crypto_key" "store" {
  for_each        = toset(["storage", "sql", "redis", "gke-secrets"])
  name            = each.value
  key_ring        = google_kms_key_ring.cell.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "7776000s"
  labels          = local.labels

  lifecycle {
    prevent_destroy = true
  }
}

# One key per organisation's Warehouse, created by warehouse-provisioner (KEY_RING = 'silo-warehouse').
resource "google_kms_key_ring" "warehouse" {
  name       = "silo-warehouse"
  location   = var.region
  depends_on = [google_project_service.apis]
}

resource "google_kms_key_ring_iam_member" "warehouse_provisioner" {
  key_ring_id = google_kms_key_ring.warehouse.id
  role        = "roles/cloudkms.admin"
  member      = "serviceAccount:${google_service_account.workload["warehouse-provisioner"].email}"
}

resource "google_kms_crypto_key_iam_member" "credential_kek" {
  crypto_key_id = google_kms_crypto_key.kek.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${google_service_account.workload["credential"].email}"
}

resource "google_kms_crypto_key_iam_member" "credential_kek_viewer" {
  crypto_key_id = google_kms_crypto_key.kek.id
  role          = "roles/cloudkms.viewer"
  member        = "serviceAccount:${google_service_account.workload["credential"].email}"
}

resource "google_kms_crypto_key_iam_member" "credential_import" {
  for_each      = toset(["roles/cloudkms.cryptoKeyDecrypter", "roles/cloudkms.publicKeyViewer", "roles/cloudkms.viewer"])
  crypto_key_id = google_kms_crypto_key.import.id
  role          = each.value
  member        = "serviceAccount:${google_service_account.workload["credential"].email}"
}

# Google's own service agents use the store keys.
data "google_storage_project_service_account" "gcs" {}

resource "google_project_service_identity" "sql" {
  provider = google-beta
  service  = "sqladmin.googleapis.com"
}

resource "google_project_service_identity" "redis" {
  provider = google-beta
  service  = "redis.googleapis.com"
}

locals {
  store_agents = {
    storage     = "serviceAccount:${data.google_storage_project_service_account.gcs.email_address}"
    sql         = "serviceAccount:${google_project_service_identity.sql.email}"
    redis       = "serviceAccount:${google_project_service_identity.redis.email}"
    gke-secrets = "serviceAccount:service-${data.google_project.this.number}@container-engine-robot.iam.gserviceaccount.com"
  }
}

resource "google_kms_crypto_key_iam_member" "store" {
  for_each      = local.store_agents
  crypto_key_id = google_kms_crypto_key.store[each.key].id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = each.value
}

locals {
  # Named for the cluster's application-layer secrets encryption.
  gke_secrets_key = google_kms_crypto_key.store["gke-secrets"]
}

# The directory's key lives in the global tier's project; the cell's credential service hashes logins with it.
resource "google_kms_crypto_key_iam_member" "credential_directory" {
  count         = var.directory_key == "" ? 0 : 1
  crypto_key_id = var.directory_key
  role          = "roles/cloudkms.signerVerifier"
  member        = "serviceAccount:${google_service_account.workload["credential"].email}"
}
