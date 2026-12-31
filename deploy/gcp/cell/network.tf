# The cell's network. CONNECT_CELL_NETWORKS is every range below: connect-runtime refuses them as
# connection targets, so a connection can never reach the cell's own stores.

resource "google_compute_network" "cell" {
  name                    = local.name
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"
  depends_on              = [google_project_service.apis]
}

resource "google_compute_subnetwork" "nodes" {
  name                     = "${local.name}-nodes"
  network                  = google_compute_network.cell.id
  region                   = var.region
  ip_cidr_range            = "10.10.0.0/20"
  private_ip_google_access = true

  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.20.0.0/14"
  }

  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.24.0.0/20"
  }

  log_config {
    aggregation_interval = "INTERVAL_5_SEC"
    flow_sampling        = 0.5
    metadata             = "INCLUDE_ALL_METADATA"
  }
}

# Cloud SQL and Memorystore are reached privately over service networking.
resource "google_compute_global_address" "services" {
  name          = "${local.name}-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  address       = "10.30.0.0"
  prefix_length = 16
  network       = google_compute_network.cell.id
}

resource "google_service_networking_connection" "services" {
  network                 = google_compute_network.cell.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.services.name]
}

# Egress through two fixed addresses, so a customer can allow Silo through their firewall by address.
resource "google_compute_address" "egress" {
  count  = 2
  name   = "${local.name}-egress-${count.index}"
  region = var.region
}

resource "google_compute_router" "cell" {
  name    = local.name
  network = google_compute_network.cell.id
  region  = var.region
}

resource "google_compute_router_nat" "cell" {
  name                               = local.name
  router                             = google_compute_router.cell.name
  region                             = var.region
  nat_ip_allocate_option             = "MANUAL_ONLY"
  nat_ips                            = google_compute_address.egress[*].self_link
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"
  min_ports_per_vm                   = 4096
  enable_dynamic_port_allocation     = true
  max_ports_per_vm                   = 65536

  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }
}

# Google's load balancers and health checks reach the nodes; the control plane reaches admission webhooks
# (cert-manager on 9443, the Gateway controller on 8443).
resource "google_compute_firewall" "health_checks" {
  name          = "${local.name}-health-checks"
  network       = google_compute_network.cell.id
  direction     = "INGRESS"
  source_ranges = ["35.191.0.0/16", "130.211.0.0/22"]

  allow {
    protocol = "tcp"
  }
}

resource "google_compute_firewall" "webhooks" {
  name          = "${local.name}-webhooks"
  network       = google_compute_network.cell.id
  direction     = "INGRESS"
  source_ranges = [local.control_plane_cidr]

  allow {
    protocol = "tcp"
    ports    = ["8443", "9443"]
  }
}

locals {
  control_plane_cidr = "172.16.0.0/28"
  cell_networks = [
    google_compute_subnetwork.nodes.ip_cidr_range,
    "10.20.0.0/14",
    "10.24.0.0/20",
    "10.30.0.0/16",
    local.control_plane_cidr,
  ]
}
