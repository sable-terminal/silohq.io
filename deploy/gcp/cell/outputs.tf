# What GC2's manifests and the cell's configuration take from here. No secret is an output.

output "cell" {
  value = {
    SILO_CELL_ID           = var.cell_id
    SILO_CELL_KIND         = var.cell_kind
    SILO_HOSTING           = "gke"
    GATEWAY_PUBLIC_HOST    = var.gateway_host
    GATEWAY_PUBLIC_ORIGIN  = "https://${var.gateway_host}"
    AGENT_ENDPOINT_HOST    = var.agent_host
    CONNECT_CELL_NETWORKS  = join(",", local.cell_networks)
    DURABLE_BUS            = var.durable_bus
    PUBSUB_PROJECT_ID      = var.durable_bus == "pubsub" ? var.project_id : null
    KMS_PROVIDER           = "gcp_kms"
    KMS_IMPORT_KEY_URI     = "${google_kms_crypto_key.import.id}/cryptoKeyVersions/1"
    KMS_DIRECTORY_KEY_URI  = var.directory_key
    OBJECT_BUCKET_FILES    = google_storage_bucket.store["files"].name
    OBJECT_BUCKET_SILOES   = google_storage_bucket.store["siloes"].name
    OBJECT_BUCKET_TILES    = google_storage_bucket.store["tiles"].name
    OBJECT_BUCKET_BACKUP   = google_storage_bucket.backup.name
    DATA_SILO_VAULT_BUCKET = google_storage_bucket.store["data-silo"].name
  }
}

output "kek_uri" {
  description = "Registered once: provision.script.ts kms --provider gcp_kms --key-uri <this>."
  value       = google_kms_crypto_key.kek.id
}

output "databases" {
  value = {
    control_private_ip = google_sql_database_instance.control.private_ip_address
    report_private_ip  = google_sql_database_instance.report.private_ip_address
    database           = google_sql_database.control.name
  }
}

output "redis_hosts" {
  value = { for k, r in google_redis_instance.store : k => "${r.host}:${r.port}" }
}

output "secrets" {
  description = "Secret Manager names, for GC2's SecretProviderClass."
  value       = { for k, s in google_secret_manager_secret.cell : k => s.secret_id }
}

output "workload_service_accounts" {
  description = "Annotate Kubernetes service account silo-<key> in namespace silo with iam.gke.io/gcp-service-account."
  value       = { for k, sa in google_service_account.workload : k => sa.email }
}

output "edge" {
  value = {
    gateway_address      = google_compute_global_address.gateway.address
    gateway_address_name = google_compute_global_address.gateway.name
    certificate_map      = google_certificate_manager_certificate_map.gateway.name
    security_policy      = google_compute_security_policy.gateway.name
    agent_address        = google_compute_address.agent.address
    data_silo_address    = google_compute_address.data_silo.address
    egress_addresses     = google_compute_address.egress[*].address
    dns_name_servers     = google_dns_managed_zone.cell.name_servers
    artifact_registry    = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.silo.repository_id}"
  }
}
