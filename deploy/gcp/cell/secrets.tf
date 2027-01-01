# Secret Manager. Generated secrets go straight in and are never printed (they are in Terraform's state,
# which only the platform team can read). Secrets from other companies' accounts get an empty secret here;
# an operator adds the value (GC6, ENG-757). The cluster reads them through the Secret Manager add-on (GC2).

# One login per service (src/db/scripts/bootstrapLocal.script.ts LOCAL_SERVICE_LOGINS, as a cell gives them),
# and the workload whose account may read its password.
locals {
  db_logins = {
    svc_auth              = { instance = "control", workloads = ["app"] }
    svc_credential        = { instance = "control", workloads = ["credential"] }
    svc_app               = { instance = "control", workloads = ["app", "files", "siloes", "warehouse-provisioner"] }
    svc_audit             = { instance = "control", workloads = ["app"] }
    svc_model_gateway     = { instance = "control", workloads = ["model-gateway"] }
    svc_outbox_relay      = { instance = "control", workloads = ["workers"] }
    svc_maintenance       = { instance = "control", workloads = ["workers"] }
    svc_billing           = { instance = "control", workloads = ["app"] }
    svc_catalogue_migrate = { instance = "control", workloads = ["app"] }
    svc_report            = { instance = "report", workloads = ["app"] }
  }

  generated = {
    identifier-hash-key      = ["app", "credential"]
    inbound-email-secret     = ["app"]
    data-silo-password       = ["app", "warehouse-provisioner"]
    data-silo-user-key       = ["app"]
    data-silo-catalog-secret = ["app", "warehouse-provisioner"]
  }

  supplied = {
    payments-api-key           = ["app"]
    payments-webhook-secret    = ["app"]
    smtp-password              = ["app", "workers"]
    ledger-client-secret       = ["app"]
    ledger-webhook-key         = ["app"]
    web-search-api-key         = ["app"]
    apns-private-key           = ["app"]
    fcm-service-account-key    = ["app"]
    web-push-vapid-private-key = ["app"]
    admin-portal-idp-secret    = ["app"]
    agent-ca-key               = ["credential"]
    agent-endpoint-tls-key     = ["app"]
    data-silo-proxy-tls-key    = ["app"]
  }

  # The cell's own signing keys (Ed25519): actions signs every write the Silo Agent makes and discovery every scan it
  # runs (spec 10.4, 10.5); connect-runtime hands the public halves to agents (deploy/k8s/generate.ts, OWN).
  signing = {
    execution-grant = ["app"]
    discovery-scan  = ["app"]
  }

  secret_readers = merge(
    { for login, l in local.db_logins : "db-${login}" => l.workloads },
    { for name, ws in local.signing : "${name}-key" => ws },
    { for name, ws in local.signing : "${name}-public-key" => ws },
    { for name, ws in local.generated : name => ws },
    { for name, ws in local.supplied : name => ws },
    { for name in keys(local.redis) : "redis-${name}-url" => ["app", "credential", "files", "siloes", "model-gateway", "workers", "warehouse-provisioner"] },
    { "sql-admin-control" = [] },
  )

  secret_grants = flatten([
    for secret, ws in local.secret_readers : [for w in ws : { secret = secret, workload = w }]
  ])
}

resource "google_secret_manager_secret" "cell" {
  for_each  = local.secret_readers
  secret_id = "${local.name}-${each.key}"
  labels    = local.labels

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis]
}

resource "random_password" "db" {
  for_each = local.db_logins
  length   = 40
  special  = false
}

resource "random_password" "generated" {
  for_each = local.generated
  length   = 48
  special  = false
}

# Each login's whole URL, as PG_CONTROL_URL_FILE and the others read it (deploy/k8s). Straight to Cloud SQL's private
# address over TLS; PgBouncer in the cluster is added when connection counts call for it.
locals {
  db_hosts = {
    control = google_sql_database_instance.control.private_ip_address
    report  = google_sql_database_instance.report.private_ip_address
  }
}

resource "google_secret_manager_secret_version" "db" {
  for_each    = local.db_logins
  secret      = google_secret_manager_secret.cell["db-${each.key}"].id
  secret_data = "postgres://${each.key}:${random_password.db[each.key].result}@${local.db_hosts[each.value.instance]}:5432/${google_sql_database.control.name}?sslmode=require"
}

resource "tls_private_key" "signing" {
  for_each  = local.signing
  algorithm = "ED25519"
}

resource "google_secret_manager_secret_version" "signing_private" {
  for_each    = local.signing
  secret      = google_secret_manager_secret.cell["${each.key}-key"].id
  secret_data = tls_private_key.signing[each.key].private_key_pem
}

resource "google_secret_manager_secret_version" "signing_public" {
  for_each    = local.signing
  secret      = google_secret_manager_secret.cell["${each.key}-public-key"].id
  secret_data = tls_private_key.signing[each.key].public_key_pem
}

resource "google_secret_manager_secret_version" "generated" {
  for_each    = local.generated
  secret      = google_secret_manager_secret.cell[each.key].id
  secret_data = random_password.generated[each.key].result
}

resource "google_secret_manager_secret_version" "sql_admin" {
  for_each    = toset(["control"])
  secret      = google_secret_manager_secret.cell["sql-admin-${each.value}"].id
  secret_data = random_password.sql_admin[each.value].result
}

# Memorystore with in-transit encryption listens on 6378; its CA is the instance's server_ca_certs.
resource "google_secret_manager_secret_version" "redis_url" {
  for_each    = local.redis
  secret      = google_secret_manager_secret.cell["redis-${each.key}-url"].id
  secret_data = "rediss://:${google_redis_instance.store[each.key].auth_string}@${google_redis_instance.store[each.key].host}:${google_redis_instance.store[each.key].port}"
}

resource "google_secret_manager_secret_iam_member" "reader" {
  for_each  = { for g in local.secret_grants : "${g.secret}/${g.workload}" => g }
  secret_id = google_secret_manager_secret.cell[each.value.secret].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.workload[each.value.workload].email}"
}
