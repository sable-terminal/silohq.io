# At a cell's limits: 2,000 organisations and 50,000 connections (D203). Extrapolated, not measured:
# docs/siloGoogleCloudCell.doc.md, "At the cell's limits".
size = {
  general_machine        = "n2-standard-16"
  general_nodes_per_zone = { min = 4, max = 8 }
  sandbox_machine        = "n2-standard-8"
  sandbox_nodes_per_zone = { min = 2, max = 4 }
  control_tier           = "db-perf-optimized-N-32"
  control_disk_gb        = 4000
  report_tier            = "db-perf-optimized-N-16"
  redis_session_gb       = 10
  redis_data_gb          = 50
  redis_state_gb         = 20
}
