variable "project_id" {
  description = "The cell's own Google Cloud project."
  type        = string
}

variable "region" {
  description = "The cell's region. Every store stays in it (residency)."
  type        = string
  default     = "europe-west2"
}

variable "zones" {
  description = "Zones the cell spreads across."
  type        = list(string)
  default     = ["europe-west2-a", "europe-west2-b", "europe-west2-c"]
}

variable "cell_id" {
  description = "SILO_CELL_ID: names every resource and the cell's hostnames."
  type        = string
  default     = "uk-lon-1"

  validation {
    condition     = can(regex("^[a-z0-9]+(-[a-z0-9]+)*$", var.cell_id))
    error_message = "A cell id is lower-case words joined by hyphens, such as uk-lon-1."
  }
}

variable "cell_kind" {
  description = "SILO_CELL_KIND: commercial (shared) or dedicated."
  type        = string
  default     = "commercial"

  validation {
    condition     = contains(["commercial", "dedicated"], var.cell_kind)
    error_message = "A Google Cloud cell is commercial or dedicated; on-site installs do not use this module."
  }
}

variable "dns_domain" {
  description = "The cell's DNS zone, delegated from silohq.io (decisionsNeeded.md D-62)."
  type        = string
  default     = "uk-lon-1.silohq.io"
}

variable "gateway_host" {
  description = "GATEWAY_PUBLIC_HOST: where people reach the cell (D-62)."
  type        = string
  default     = "app.uk-lon-1.silohq.io"
}

variable "agent_host" {
  description = "AGENT_ENDPOINT_HOST: where Silo Agents in customers' networks connect."
  type        = string
  default     = "agent.uk-lon-1.silohq.io"
}

variable "data_silo_host" {
  description = "DATA_SILO_PROXY_ADDRESS host: customers' own SQL tools reach the Data Silo here (ENG-693)."
  type        = string
  default     = "sql.uk-lon-1.silohq.io"
}

variable "staff_networks" {
  description = "Networks allowed to reach the cluster's control plane (Silo's operators)."
  type = list(object({
    cidr = string
    name = string
  }))
  default = []
}

variable "durable_bus" {
  description = "DURABLE_BUS: jetstream (NATS in the cluster, as every local run uses) or pubsub (decisionsNeeded.md D-61)."
  type        = string
  default     = "jetstream"

  validation {
    condition     = contains(["jetstream", "pubsub"], var.durable_bus)
    error_message = "jetstream or pubsub."
  }
}

variable "size" {
  description = "Capacity. launch.tfvars and limits.tfvars hold the two sizes priced in docs/siloGoogleCloudCell.doc.md."
  type = object({
    general_machine        = string # node machine type for Silo's processes
    general_nodes_per_zone = object({ min = number, max = number })
    sandbox_machine        = string # gVisor nodes for the sandbox, browser and setup pods
    sandbox_nodes_per_zone = object({ min = number, max = number })
    control_tier           = string # pg-control, Cloud SQL Enterprise Plus
    control_disk_gb        = number
    report_tier            = string # pg-control's read replica (silo_report)
    redis_session_gb       = number
    redis_data_gb          = number
    redis_state_gb         = number
  })
}

variable "lock_backup_retention" {
  description = "Locks object-backup's retention. Irreversible: set true at GC8 once the retention period is confirmed."
  type        = bool
  default     = false
}

variable "deletion_protection" {
  description = "Guards the cluster and databases against terraform destroy."
  type        = bool
  default     = true
}

variable "alert_emails" {
  description = "Who is told of tickets and, until a paging tool is chosen, of pages (ENG-758)."
  type        = list(string)
  default     = []
}

variable "pagerduty_integration_key" {
  description = "The paging tool's integration key, if it is PagerDuty (ENG-758: the company chooses the tool)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "log_retention_days" {
  description = "How long the cell's logs are kept. 90 days; nothing in the spec or operations doc sets it."
  type        = number
  default     = 90
}

variable "directory_key" {
  description = "The global tier's directory MAC key (deploy/gcp/global output directory_key_uri): the cell's credential service hashes logins with it."
  type        = string
  default     = ""
}
