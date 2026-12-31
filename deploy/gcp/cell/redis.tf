# The three Redis stores (REDIS_SESSION_URL, REDIS_DATA_URL, REDIS_STATE_URL). Nothing in them is the only
# copy: sessions rebuild from Postgres, queries retry, live groups resnapshot (operations doc, section 5),
# so none is persisted. Sessions and state never evict; the data cache evicts keys that carry a TTL.

locals {
  redis = {
    session = { gb = var.size.redis_session_gb, policy = "noeviction" }
    data    = { gb = var.size.redis_data_gb, policy = "volatile-lru" }
    state   = { gb = var.size.redis_state_gb, policy = "noeviction" }
  }
}

resource "google_redis_instance" "store" {
  for_each = local.redis

  name               = "${local.name}-${each.key}"
  tier               = "STANDARD_HA"
  memory_size_gb     = each.value.gb
  region             = var.region
  redis_version      = "REDIS_7_2"
  connect_mode       = "PRIVATE_SERVICE_ACCESS"
  authorized_network = google_compute_network.cell.id

  auth_enabled            = true
  transit_encryption_mode = "SERVER_AUTHENTICATION"
  customer_managed_key    = google_kms_crypto_key.store["redis"].id

  redis_configs = {
    maxmemory-policy = each.value.policy
  }

  maintenance_policy {
    weekly_maintenance_window {
      day = "SUNDAY"
      start_time {
        hours = 3
      }
    }
  }

  labels     = merge(local.labels, { silo-store = "redis-${each.key}" })
  depends_on = [google_service_networking_connection.services, google_kms_crypto_key_iam_member.store]
}
