# The cell's Postgres stores (docs/siloOperations.doc.md section 5).
# - pg-control: Enterprise Plus, regional (synchronous standby: zone loss RPO 0, RTO 2 minutes),
#   point-in-time recovery for 35 days.
# - its read replica: silo_report reads there (PG_REPORT_URL).
# - pg-capture: not a store of its own yet. Capture's tables are in pg-control today (siloes-capture reads
#   pool('control')), so they share its recovery. A separate instance is added when the code splits it out.
# Monthly exports to object-backup for 12 months are backup.tf's. PgBouncer runs in the cluster (GC2).
# Logins are made by the cell's bootstrap Job (src/db/bootstrap/cell.bootstrap.sql), with the passwords
# secrets.tf generates; Terraform makes only the administrator.

resource "google_sql_database_instance" "control" {
  name                = "${local.name}-control"
  database_version    = "POSTGRES_16"
  region              = var.region
  encryption_key_name = google_kms_crypto_key.store["sql"].id
  deletion_protection = var.deletion_protection

  settings {
    edition           = "ENTERPRISE_PLUS"
    tier              = var.size.control_tier
    availability_type = "REGIONAL"
    disk_type         = "PD_SSD"
    disk_size         = var.size.control_disk_gb
    disk_autoresize   = true
    user_labels       = merge(local.labels, { silo-store = "pg-control" })

    ip_configuration {
      ipv4_enabled                                  = false
      private_network                               = google_compute_network.cell.id
      ssl_mode                                      = "ENCRYPTED_ONLY"
      enable_private_path_for_google_cloud_services = true
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 35
      start_time                     = "02:00"

      backup_retention_settings {
        retained_backups = 35
        retention_unit   = "COUNT"
      }
    }

    # Off at launch: the working set fits in memory, and the cache is priced on its own.
    data_cache_config {
      data_cache_enabled = false
    }

    insights_config {
      query_insights_enabled  = true
      record_application_tags = true
      record_client_address   = false
    }

    maintenance_window {
      day          = 7
      hour         = 2
      update_track = "stable"
    }

    database_flags {
      name  = "max_connections"
      value = "1000"
    }

    database_flags {
      name  = "log_min_duration_statement"
      value = "1000"
    }

    database_flags {
      name  = "cloudsql.enable_pgaudit"
      value = "on"
    }
  }

  depends_on = [google_service_networking_connection.services, google_kms_crypto_key_iam_member.store]
}

resource "google_sql_database_instance" "report" {
  name                 = "${local.name}-report"
  database_version     = "POSTGRES_16"
  region               = var.region
  master_instance_name = google_sql_database_instance.control.name
  encryption_key_name  = google_kms_crypto_key.store["sql"].id
  deletion_protection  = var.deletion_protection

  replica_configuration {
    failover_target = false
  }

  settings {
    edition           = "ENTERPRISE_PLUS"
    tier              = var.size.report_tier
    availability_type = "ZONAL"
    disk_type         = "PD_SSD"
    disk_autoresize   = true
    user_labels       = merge(local.labels, { silo-store = "pg-control-report" })

    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.cell.id
      ssl_mode        = "ENCRYPTED_ONLY"
    }
  }
}

resource "google_sql_database" "control" {
  name     = "silo"
  instance = google_sql_database_instance.control.name
}

# The administrator the bootstrap Job connects as (cloudsqlsuperuser). Never used by a Silo process.
resource "random_password" "sql_admin" {
  for_each = toset(["control"])
  length   = 40
  special  = false
}

resource "google_sql_user" "admin" {
  for_each = {
    control = google_sql_database_instance.control.name
  }
  name     = "silo_admin"
  instance = each.value
  password = random_password.sql_admin[each.key].result
}
