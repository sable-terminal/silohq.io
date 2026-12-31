# What the cell is reached at: the gateway behind Google's global HTTPS load balancer (made by GC2's Gateway,
# using this address, certificate map and Cloud Armor policy), and two TCP load balancers for the Silo Agent
# endpoint and the Data Silo proxy (GC2's LoadBalancer Services, using these regional addresses).

resource "google_artifact_registry_repository" "silo" {
  repository_id = "silo"
  location      = var.region
  format        = "DOCKER"
  description   = "Silo's images (GC1), pushed by the release pipeline (GC4)."
  labels        = local.labels

  docker_config {
    immutable_tags = true
  }

  cleanup_policies {
    id     = "keep-recent-releases"
    action = "KEEP"
    most_recent_versions {
      keep_count = 20
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_compute_global_address" "gateway" {
  name = "${local.name}-gateway"
}

resource "google_compute_address" "agent" {
  name   = "${local.name}-agent"
  region = var.region
}

resource "google_compute_address" "data_silo" {
  name   = "${local.name}-data-silo"
  region = var.region
}

resource "google_dns_managed_zone" "cell" {
  name        = local.name
  dns_name    = "${var.dns_domain}."
  description = "Silo cell ${var.cell_id}. Delegated from silohq.io by NS records there."
  labels      = local.labels

  dnssec_config {
    state = "on"
  }

  depends_on = [google_project_service.apis]
}

resource "google_dns_record_set" "hosts" {
  for_each = {
    (var.gateway_host)   = google_compute_global_address.gateway.address
    (var.agent_host)     = google_compute_address.agent.address
    (var.data_silo_host) = google_compute_address.data_silo.address
  }
  managed_zone = google_dns_managed_zone.cell.name
  name         = "${each.key}."
  type         = "A"
  ttl          = 300
  rrdatas      = [each.value]
}

# The gateway's certificate, Google-managed, proved by DNS in the cell's zone.
resource "google_certificate_manager_dns_authorization" "gateway" {
  name   = "${local.name}-gateway"
  domain = var.gateway_host
}

resource "google_dns_record_set" "gateway_authorization" {
  managed_zone = google_dns_managed_zone.cell.name
  name         = google_certificate_manager_dns_authorization.gateway.dns_resource_record[0].name
  type         = google_certificate_manager_dns_authorization.gateway.dns_resource_record[0].type
  ttl          = 300
  rrdatas      = [google_certificate_manager_dns_authorization.gateway.dns_resource_record[0].data]
}

resource "google_certificate_manager_certificate" "gateway" {
  name = "${local.name}-gateway"

  managed {
    domains            = [var.gateway_host]
    dns_authorizations = [google_certificate_manager_dns_authorization.gateway.id]
  }
}

resource "google_certificate_manager_certificate_map" "gateway" {
  name = "${local.name}-gateway"
}

resource "google_certificate_manager_certificate_map_entry" "gateway" {
  name         = "${local.name}-gateway"
  map          = google_certificate_manager_certificate_map.gateway.name
  hostname     = var.gateway_host
  certificates = [google_certificate_manager_certificate.gateway.id]
}

# Cloud Armor in front of the gateway: Google's WAF rules (logged, not enforced, until a week of real
# traffic shows no false refusals), and a per-address rate limit above the gateway's own per-organisation
# quota, so floods stop at the edge.
resource "google_compute_security_policy" "gateway" {
  name = "${local.name}-gateway"

  adaptive_protection_config {
    layer_7_ddos_defense_config {
      enable = true
    }
  }

  rule {
    action   = "throttle"
    priority = 1000
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
    rate_limit_options {
      conform_action = "allow"
      exceed_action  = "deny(429)"
      enforce_on_key = "IP"
      rate_limit_threshold {
        count        = 3000
        interval_sec = 60
      }
    }
    description = "Per address: 3,000 requests a minute."
  }

  rule {
    action   = "deny(403)"
    priority = 2000
    preview  = true
    match {
      expr {
        expression = "evaluatePreconfiguredWaf('sqli-v33-stable', {'sensitivity': 1}) || evaluatePreconfiguredWaf('xss-v33-stable', {'sensitivity': 1})"
      }
    }
    description = "Google's SQL injection and cross-site scripting rules, previewed."
  }

  rule {
    action   = "allow"
    priority = 2147483647
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
    description = "Everything else."
  }
}
