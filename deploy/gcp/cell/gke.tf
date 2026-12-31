# Regional GKE Standard: Silo's processes on the general pool, untrusted code (the sandbox, the browser,
# providers' setup tools) on a gVisor pool (GKE Sandbox). Manifests are GC2's (ENG-753).

resource "google_service_account" "nodes" {
  account_id   = "${local.name}-nodes"
  display_name = "Silo ${var.cell_id}: GKE nodes"
}

resource "google_project_iam_member" "nodes" {
  for_each = toset([
    "roles/logging.logWriter",
    "roles/monitoring.metricWriter",
    "roles/monitoring.viewer",
    "roles/stackdriver.resourceMetadata.writer",
    "roles/artifactregistry.reader",
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.nodes.email}"
}

resource "google_container_cluster" "cell" {
  name     = local.name
  location = var.region

  network         = google_compute_network.cell.id
  subnetwork      = google_compute_subnetwork.nodes.id
  networking_mode = "VPC_NATIVE"

  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  remove_default_node_pool = true
  initial_node_count       = 1

  # Dataplane V2 enforces the NetworkPolicies GC2 writes.
  datapath_provider = "ADVANCED_DATAPATH"

  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
    master_ipv4_cidr_block  = local.control_plane_cidr
  }

  master_authorized_networks_config {
    dynamic "cidr_blocks" {
      for_each = var.staff_networks
      content {
        cidr_block   = cidr_blocks.value.cidr
        display_name = cidr_blocks.value.name
      }
    }
  }

  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  database_encryption {
    state    = "ENCRYPTED"
    key_name = local.gke_secrets_key.id
  }

  release_channel {
    channel = "REGULAR"
  }

  gateway_api_config {
    channel = "CHANNEL_STANDARD"
  }

  # Pods read their secrets from Secret Manager as files (deploy/k8s, SecretProviderClass per kind of process).
  secret_manager_config {
    enabled = true
  }

  enable_shielded_nodes = true

  security_posture_config {
    mode               = "BASIC"
    vulnerability_mode = "VULNERABILITY_BASIC"
  }

  logging_config {
    enable_components = ["SYSTEM_COMPONENTS", "WORKLOADS"]
  }

  monitoring_config {
    enable_components = ["SYSTEM_COMPONENTS"]
    managed_prometheus {
      enabled = true
    }
  }

  # Upgrades only at night at weekends, London time.
  maintenance_policy {
    recurring_window {
      start_time = "2027-01-02T01:00:00Z"
      end_time   = "2027-01-02T05:00:00Z"
      recurrence = "FREQ=WEEKLY;BYDAY=SA,SU"
    }
  }

  resource_labels     = local.labels
  deletion_protection = var.deletion_protection

  depends_on = [google_kms_crypto_key_iam_member.store]
}

resource "google_container_node_pool" "general" {
  name     = "general"
  cluster  = google_container_cluster.cell.id
  location = var.region

  autoscaling {
    min_node_count = var.size.general_nodes_per_zone.min
    max_node_count = var.size.general_nodes_per_zone.max
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }

  node_config {
    machine_type    = var.size.general_machine
    disk_type       = "pd-balanced"
    disk_size_gb    = 100
    image_type      = "COS_CONTAINERD"
    service_account = google_service_account.nodes.email
    oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]
    labels          = merge(local.labels, { silo-pool = "general" })

    workload_metadata_config {
      mode = "GKE_METADATA"
    }

    shielded_instance_config {
      enable_secure_boot          = true
      enable_integrity_monitoring = true
    }
  }
}

# GKE Sandbox: gVisor. GKE taints these nodes so only pods asking for the gvisor runtime class land here.
resource "google_container_node_pool" "sandbox" {
  name     = "sandbox"
  cluster  = google_container_cluster.cell.id
  location = var.region

  autoscaling {
    min_node_count = var.size.sandbox_nodes_per_zone.min
    max_node_count = var.size.sandbox_nodes_per_zone.max
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }

  node_config {
    machine_type    = var.size.sandbox_machine
    disk_type       = "pd-balanced"
    disk_size_gb    = 100
    image_type      = "COS_CONTAINERD"
    service_account = google_service_account.nodes.email
    oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]
    labels          = merge(local.labels, { silo-pool = "sandbox" })

    sandbox_config {
      type = "gvisor"
    }

    workload_metadata_config {
      mode = "GKE_METADATA"
    }

    shielded_instance_config {
      enable_secure_boot          = true
      enable_integrity_monitoring = true
    }
  }
}

# Workload identity: each kind of Silo process acts as its own Google service account, bound to the
# Kubernetes service account silo-<name> in the namespace silo (GC2 names them the same).
locals {
  workloads = {
    app                   = []
    credential            = []
    files                 = []
    siloes                = ["roles/bigquery.dataEditor", "roles/bigquery.jobUser"]
    model-gateway         = ["roles/aiplatform.user"]
    workers               = []
    warehouse-provisioner = ["roles/bigquery.admin"]
    fleet-agent           = []
  }

  workload_roles = flatten([
    for workload, roles in local.workloads : [for role in roles : { workload = workload, role = role }]
  ])
}

resource "google_service_account" "workload" {
  for_each     = local.workloads
  account_id   = "${local.name}-${each.key}"
  display_name = "Silo ${var.cell_id}: ${each.key}"
}

resource "google_service_account_iam_member" "workload_identity" {
  for_each           = local.workloads
  service_account_id = google_service_account.workload[each.key].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[silo/silo-${each.key}]"
}

resource "google_project_iam_member" "workload" {
  for_each = { for r in local.workload_roles : "${r.workload}/${r.role}" => r }
  project  = var.project_id
  role     = each.value.role
  member   = "serviceAccount:${google_service_account.workload[each.value.workload].email}"
}
