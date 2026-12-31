# Monthly snapshots of pg-control (which holds Capture today), exported to object-backup on the 1st at 03:00 UTC and kept
# there under its retention (operations doc, section 5). Cloud Scheduler calls the Cloud SQL Admin API; the
# instance's own service agent writes the file. The row-count manifest beside each snapshot
# (restore.script.ts manifest) is a CronJob in the cluster (GC2), run by the workers' account.

resource "google_service_account" "backup" {
  account_id   = "${local.name}-backup"
  display_name = "Silo ${var.cell_id}: monthly database exports"
}

resource "google_project_iam_member" "backup_export" {
  project = var.project_id
  role    = "roles/cloudsql.viewer"
  member  = "serviceAccount:${google_service_account.backup.email}"
}

resource "google_storage_bucket_iam_member" "sql_agent_backup" {
  for_each = {
    control = google_sql_database_instance.control.service_account_email_address
  }
  bucket = google_storage_bucket.backup.name
  role   = "roles/storage.objectCreator"
  member = "serviceAccount:${each.value}"
}

resource "google_cloud_scheduler_job" "monthly_export" {
  for_each = {
    control = { instance = google_sql_database_instance.control.name, database = google_sql_database.control.name }
  }

  name      = "${local.name}-${each.key}-monthly-export"
  region    = var.region
  schedule  = "0 3 1 * *"
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "https://sqladmin.googleapis.com/v1/projects/${var.project_id}/instances/${each.value.instance}/export"
    body = base64encode(jsonencode({
      exportContext = {
        fileType  = "SQL"
        databases = [each.value.database]
        offload   = true
        # Cloud Scheduler cannot put the date in the name; Cloud SQL appends nothing, so each month's file is
        # a new object version of the same name, kept by versioning and the retention lock.
        uri = "gs://${google_storage_bucket.backup.name}/cell/sql/${each.key}/monthly.sql.gz"
      }
    }))

    oauth_token {
      service_account_email = google_service_account.backup.email
    }
  }

  depends_on = [google_project_service.apis]
}
