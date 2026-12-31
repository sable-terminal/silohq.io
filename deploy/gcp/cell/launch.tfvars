# Launch size: the first shared cell at opening (docs/siloGoogleCloudCell.doc.md, "Launch").
size = {
  general_machine        = "n2-standard-8"
  general_nodes_per_zone = { min = 1, max = 3 }
  sandbox_machine        = "n2-standard-4"
  sandbox_nodes_per_zone = { min = 1, max = 2 }
  control_tier           = "db-perf-optimized-N-4"
  control_disk_gb        = 200
  report_tier            = "db-perf-optimized-N-2"
  redis_session_gb       = 2
  redis_data_gb          = 5
  redis_state_gb         = 2
}
