# Cloud Storage: OBJECT_BUCKET_FILES, OBJECT_BUCKET_SILOES, OBJECT_BUCKET_TILES, OBJECT_BUCKET_BACKUP, and the
# Data Silo's tables (DATA_SILO_VAULT_BUCKET, GC5). All in the cell's region, under the cell's storage key,
# never public.

locals {
  buckets = {
    files     = { versioned = true, noncurrent_days = 30 }
    siloes    = { versioned = false, noncurrent_days = 0 }
    tiles     = { versioned = false, noncurrent_days = 0 }
    data-silo = { versioned = false, noncurrent_days = 0 }
  }
}

resource "google_storage_bucket" "store" {
  for_each = local.buckets

  name                        = "${local.name}-${each.key}"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  labels                      = merge(local.labels, { silo-store = each.key })

  versioning {
    enabled = each.value.versioned
  }

  encryption {
    default_kms_key_name = google_kms_crypto_key.store["storage"].id
  }

  dynamic "lifecycle_rule" {
    for_each = each.value.noncurrent_days > 0 ? [1] : []
    content {
      condition {
        days_since_noncurrent_time = each.value.noncurrent_days
      }
      action {
        type = "Delete"
      }
    }
  }

  depends_on = [google_kms_crypto_key_iam_member.store]
}

# object-backup: database exports, row-count manifests, the purge ledger and tenant-migration bundles.
# Write-once: objects cannot be deleted or replaced for 13 months (monthly snapshots kept 12 months).
resource "google_storage_bucket" "backup" {
  name                        = "${local.name}-backup"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  labels                      = merge(local.labels, { silo-store = "object-backup" })

  versioning {
    enabled = true
  }

  retention_policy {
    retention_period = 34214400 # 396 days
    is_locked        = var.lock_backup_retention
  }

  encryption {
    default_kms_key_name = google_kms_crypto_key.store["storage"].id
  }

  lifecycle_rule {
    condition {
      age = 90
    }
    action {
      type          = "SetStorageClass"
      storage_class = "COLDLINE"
    }
  }

  depends_on = [google_kms_crypto_key_iam_member.store]
}

locals {
  bucket_grants = {
    "files/app"      = { bucket = google_storage_bucket.store["files"].name, workload = "app" }
    "files/files"    = { bucket = google_storage_bucket.store["files"].name, workload = "files" }
    "tiles/files"    = { bucket = google_storage_bucket.store["tiles"].name, workload = "files" }
    "siloes/siloes"  = { bucket = google_storage_bucket.store["siloes"].name, workload = "siloes" }
    "data-silo/app"  = { bucket = google_storage_bucket.store["data-silo"].name, workload = "app" }
    "files/workers"  = { bucket = google_storage_bucket.store["files"].name, workload = "workers" }
    "backup/workers" = { bucket = google_storage_bucket.backup.name, workload = "workers" }
  }
}

resource "google_storage_bucket_iam_member" "workload" {
  for_each = local.bucket_grants
  bucket   = each.value.bucket
  role     = "roles/storage.objectAdmin"
  member   = "serviceAccount:${google_service_account.workload[each.value.workload].email}"
}
