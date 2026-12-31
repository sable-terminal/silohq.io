# Monitoring, alerts and paging (ENG-758, GC7), as docs/siloOperations.doc.md sets them.
#
# Every process sends OpenTelemetry to the collector in the cell (OTEL_EXPORTER_OTLP_ENDPOINT); GC2's collector
# exports metrics to Cloud Monitoring as workload.googleapis.com/<name> and turns spans into a duration metric
# (the spanmetrics connector). What is measured:
# - silo.operations {operation, outcome: ok | refusal | error}: every request a route answers
#   (request.middleware.ts). The gateway's public routes are operation "gateway.<name>".
# - silo.<gauge>: each process signal (signals.infra.ts), the same values the Fleet agent's gates read.
# - silo.outbox.dead_lettered, silo.redaction_violations: counters.
# The release-gate page is the global tier's (fleet-control holds the verdicts): GC4.

locals {
  m = "workload.googleapis.com"

  # A refusal (bounds, capacity, an unreachable source) is a correct answer, not a failure (section 1).
  public_ops = "metric.label.operation = monitoring.regex.full_match(\"gateway\\\\..*\")"
  login_ops  = "metric.label.operation = monitoring.regex.full_match(\"gateway\\\\.(signIn|completeOidc|completeSaml)|auth\\\\.login\")"
}

resource "google_monitoring_notification_channel" "email" {
  for_each     = toset(var.alert_emails)
  display_name = "Silo ${var.cell_id}: ${each.value}"
  type         = "email"
  labels = {
    email_address = each.value
  }
}

resource "google_monitoring_notification_channel" "pager" {
  count        = var.pagerduty_integration_key == "" ? 0 : 1
  display_name = "Silo ${var.cell_id}: on call"
  type         = "pagerduty"
  sensitive_labels {
    service_key = var.pagerduty_integration_key
  }
}

locals {
  ticket_channels = [for c in google_monitoring_notification_channel.email : c.id]
  # Until a paging tool is chosen, pages go to the same people by email.
  page_channels = length(google_monitoring_notification_channel.pager) > 0 ? [google_monitoring_notification_channel.pager[0].id] : local.ticket_channels
}

# ---- Service level objectives (section 1) -------------------------------------------------------------

resource "google_monitoring_custom_service" "cell" {
  service_id   = "${local.name}-gateway"
  display_name = "Silo ${var.cell_id}"
}

resource "google_monitoring_slo" "api_availability" {
  service             = google_monitoring_custom_service.cell.service_id
  slo_id              = "api-availability"
  display_name        = "API availability: public routes answered without an error"
  goal                = var.cell_kind == "dedicated" ? 0.9995 : 0.999
  rolling_period_days = 28

  request_based_sli {
    good_total_ratio {
      bad_service_filter   = "metric.type=\"${local.m}/silo.operations\" ${local.public_ops} metric.label.outcome=\"error\""
      total_service_filter = "metric.type=\"${local.m}/silo.operations\" ${local.public_ops}"
    }
  }
}

resource "google_monitoring_slo" "login_availability" {
  service             = google_monitoring_custom_service.cell.service_id
  slo_id              = "login-availability"
  display_name        = "Login availability: sign-in and single sign-on returns"
  goal                = 0.9995
  rolling_period_days = 28

  request_based_sli {
    good_total_ratio {
      bad_service_filter   = "metric.type=\"${local.m}/silo.operations\" ${local.login_ops} metric.label.outcome=\"error\""
      total_service_filter = "metric.type=\"${local.m}/silo.operations\" ${local.login_ops}"
    }
  }
}

# Latency, from spans: Standard compile p95 under 8 s (section 1). The other latency objectives (live deltas,
# query bands, Action execution) need span pairs or source time taken out, which the collector cannot do; they
# are measured from traces in the weekly review until the code reports them as metrics.
resource "google_monitoring_slo" "compile_latency" {
  service             = google_monitoring_custom_service.cell.service_id
  slo_id              = "compile-latency"
  display_name        = "Compile: 95% under 8 seconds"
  goal                = 0.95
  rolling_period_days = 28

  request_based_sli {
    distribution_cut {
      distribution_filter = "metric.type=\"${local.m}/traces.span.metrics.duration\" metric.label.span_name=\"compile.compileQuestion\""
      range {
        max = 8000
      }
    }
  }
}

# Multi-window burn-rate alerts: page at 14.4 times over both an hour and five minutes, or 6 times over both six
# hours and thirty minutes; ticket at once over three days.
locals {
  burns = {
    fast   = { rate = 14.4, long = "3600s", short = "300s", page = true }
    slow   = { rate = 6, long = "21600s", short = "1800s", page = true }
    ticket = { rate = 1, long = "259200s", short = "21600s", page = false }
  }
  slos = {
    api     = google_monitoring_slo.api_availability.id
    login   = google_monitoring_slo.login_availability.id
    compile = google_monitoring_slo.compile_latency.id
  }
  burn_alerts = { for pair in setproduct(keys(local.slos), keys(local.burns)) : "${pair[0]}-${pair[1]}" => { slo = local.slos[pair[0]], burn = local.burns[pair[1]] } }
}

resource "google_monitoring_alert_policy" "burn" {
  for_each     = local.burn_alerts
  display_name = "Silo ${var.cell_id}: SLO burn, ${each.key}"
  combiner     = "AND"
  severity     = each.value.burn.page ? "CRITICAL" : "WARNING"

  conditions {
    display_name = "Burn over the long window"
    condition_threshold {
      filter          = "select_slo_burn_rate(\"${each.value.slo}\", \"${each.value.burn.long}\")"
      comparison      = "COMPARISON_GT"
      threshold_value = each.value.burn.rate
      duration        = "0s"
    }
  }

  conditions {
    display_name = "Burn over the short window"
    condition_threshold {
      filter          = "select_slo_burn_rate(\"${each.value.slo}\", \"${each.value.burn.short}\")"
      comparison      = "COMPARISON_GT"
      threshold_value = each.value.burn.rate
      duration        = "0s"
    }
  }

  documentation {
    content   = "Runbook: docs/siloOperations.doc.md section 4, SLO burn."
    mime_type = "text/markdown"
  }

  notification_channels = each.value.burn.page ? local.page_channels : local.ticket_channels
}

# ---- Pages (section 2) -------------------------------------------------------------------------------

locals {
  pages = {
    audit-backlog-age = {
      name      = "Audit backlog: the oldest unpublished event is over 5 minutes old"
      filter    = "metric.type=\"${local.m}/silo.audit_outbox_oldest_seconds\""
      threshold = 300
      aligner   = "ALIGN_MAX"
    }
    audit-dead-lettered = {
      name      = "Audit backlog: an outbox row was dead-lettered"
      filter    = "metric.type=\"${local.m}/silo.outbox.dead_lettered\""
      threshold = 0
      aligner   = "ALIGN_DELTA"
    }
    redis-session-ttl = {
      name      = "Redis keys without a TTL: sessions"
      filter    = "metric.type=\"${local.m}/silo.redis_session_keys_without_ttl\""
      threshold = 0
      aligner   = "ALIGN_MAX"
    }
    redis-data-ttl = {
      name      = "Redis keys without a TTL: data"
      filter    = "metric.type=\"${local.m}/silo.redis_data_keys_without_ttl\""
      threshold = 0
      aligner   = "ALIGN_MAX"
    }
    redis-state-ttl = {
      name      = "Redis keys without a TTL: state"
      filter    = "metric.type=\"${local.m}/silo.redis_state_keys_without_ttl\""
      threshold = 0
      aligner   = "ALIGN_MAX"
    }
    redaction = {
      name      = "Redaction match (SEV1 until shown otherwise)"
      filter    = "metric.type=\"${local.m}/silo.redaction_violations\""
      threshold = 0
      aligner   = "ALIGN_DELTA"
    }
  }
}

resource "google_monitoring_alert_policy" "page" {
  for_each     = local.pages
  display_name = "Silo ${var.cell_id}: ${each.value.name}"
  combiner     = "OR"
  severity     = "CRITICAL"

  conditions {
    display_name = each.value.name
    condition_threshold {
      filter          = each.value.filter
      comparison      = "COMPARISON_GT"
      threshold_value = each.value.threshold
      duration        = "0s"
      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = each.value.aligner
        cross_series_reducer = each.value.aligner == "ALIGN_DELTA" ? "REDUCE_SUM" : "REDUCE_MAX"
      }
    }
  }

  documentation {
    content   = "Runbook: docs/siloOperations.doc.md section 4."
    mime_type = "text/markdown"
  }

  notification_channels = local.page_channels
}

# Unwrap anomaly: over three times the same hour's median of the previous four weeks. PromQL compares this
# hour with the median of the same hour in each of the four weeks before.
resource "google_monitoring_alert_policy" "unwrap_anomaly" {
  display_name = "Silo ${var.cell_id}: credential unwraps over three times the usual for this hour"
  combiner     = "OR"
  severity     = "CRITICAL"

  conditions {
    display_name = "Unwraps against the previous four weeks"
    condition_prometheus_query_language {
      query    = <<-PROMQL
        sum(workload_googleapis_com:silo_credential_unwraps_5m)
          > 3 * quantile(0.5,
            label_replace(sum(workload_googleapis_com:silo_credential_unwraps_5m offset 1w), "w", "1", "", "") or
            label_replace(sum(workload_googleapis_com:silo_credential_unwraps_5m offset 2w), "w", "2", "", "") or
            label_replace(sum(workload_googleapis_com:silo_credential_unwraps_5m offset 3w), "w", "3", "", "") or
            label_replace(sum(workload_googleapis_com:silo_credential_unwraps_5m offset 4w), "w", "4", "", ""))
      PROMQL
      duration = "300s"
    }
  }

  documentation {
    content   = "Runbook: docs/siloOperations.doc.md section 4. An unwrap outside a request (no correlation id in iam.credential_unwraps) also pages: the credential service logs it."
    mime_type = "text/markdown"
  }

  notification_channels = local.page_channels
}

# ---- From outside the cell ---------------------------------------------------------------------------

resource "google_monitoring_uptime_check_config" "gateway" {
  display_name = "Silo ${var.cell_id}: the app answers from outside"
  timeout      = "10s"
  period       = "60s"

  http_check {
    path         = "/"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = var.gateway_host
    }
  }

  content_matchers {
    content = "<title"
    matcher = "CONTAINS_STRING"
  }
}

resource "google_monitoring_alert_policy" "uptime" {
  display_name = "Silo ${var.cell_id}: the app is not answering from outside"
  combiner     = "OR"
  severity     = "CRITICAL"

  conditions {
    display_name = "Uptime check failing from two or more places"
    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" resource.type=\"uptime_url\" metric.label.check_id=\"${google_monitoring_uptime_check_config.gateway.uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "120s"
      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.project_id"]
      }
    }
  }

  notification_channels = local.page_channels
}

# ---- Logs ---------------------------------------------------------------------------------------------
# Kept in the cell's region, not Google's global default bucket: every log line goes to a regional bucket, and
# the _Default sink keeps none.

resource "google_logging_project_bucket_config" "cell" {
  project        = var.project_id
  location       = var.region
  bucket_id      = local.name
  retention_days = var.log_retention_days
  description    = "Silo ${var.cell_id}: every log line, kept in the cell's region."
}

resource "google_logging_project_sink" "cell" {
  name                   = local.name
  destination            = "logging.googleapis.com/${google_logging_project_bucket_config.cell.id}"
  filter                 = ""
  unique_writer_identity = true
}

resource "google_logging_project_exclusion" "default_keeps_none" {
  name        = "${local.name}-regional-only"
  description = "Every log line is kept in the regional bucket instead."
  filter      = "logName:\"projects/${var.project_id}/logs/\""
  depends_on  = [google_logging_project_sink.cell]
}
