# One HTTPS load balancer for the global tier: the directory and fleet-control from Cloud Run, and the status page from
# its bucket through Cloud CDN, each on its own hostname with a Google-managed certificate.

resource "google_compute_global_address" "edge" {
  name = "${local.name}-edge"
}

resource "google_compute_managed_ssl_certificate" "edge" {
  name = "${local.name}-edge"
  managed {
    domains = [var.hosts.directory, var.hosts.fleet, var.hosts.status]
  }
}

resource "google_compute_region_network_endpoint_group" "run" {
  for_each              = toset(["directory", "fleet-control"])
  name                  = "${local.name}-${each.key}"
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.service[each.key].name
  }
}

resource "google_compute_backend_service" "run" {
  for_each              = google_compute_region_network_endpoint_group.run
  name                  = "${local.name}-${each.key}"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTPS"
  backend {
    group = each.value.id
  }
}

resource "google_compute_backend_bucket" "status" {
  name        = "${local.name}-status"
  bucket_name = google_storage_bucket.status.name
  enable_cdn  = true
}

resource "google_compute_url_map" "edge" {
  name            = "${local.name}-edge"
  default_service = google_compute_backend_bucket.status.id

  host_rule {
    hosts        = [var.hosts.directory]
    path_matcher = "directory"
  }
  host_rule {
    hosts        = [var.hosts.fleet]
    path_matcher = "fleet"
  }
  host_rule {
    hosts        = [var.hosts.status]
    path_matcher = "status"
  }

  path_matcher {
    name            = "directory"
    default_service = google_compute_backend_service.run["directory"].id
  }
  path_matcher {
    name            = "fleet"
    default_service = google_compute_backend_service.run["fleet-control"].id
  }
  path_matcher {
    name            = "status"
    default_service = google_compute_backend_bucket.status.id
  }
}

resource "google_compute_target_https_proxy" "edge" {
  name             = "${local.name}-edge"
  url_map          = google_compute_url_map.edge.id
  ssl_certificates = [google_compute_managed_ssl_certificate.edge.id]
}

resource "google_compute_global_forwarding_rule" "edge" {
  name                  = "${local.name}-edge"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.edge.id
  port_range            = "443"
  target                = google_compute_target_https_proxy.edge.id
}

output "edge_address" {
  description = "Point the three hostnames here (A records in silohq.io)."
  value       = google_compute_global_address.edge.address
}

# Reached only through the load balancer (ingress above); each service authenticates its own callers (a cell by its
# registration, staff by sign-in), so Cloud Run itself lets the balancer's requests through.
resource "google_cloud_run_v2_service_iam_member" "invoker" {
  for_each = toset(["directory", "fleet-control"])
  name     = google_cloud_run_v2_service.service[each.key].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
