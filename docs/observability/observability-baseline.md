# ASSO QR Order — Observability Baseline Proposal

**Status:** Proposal — not yet approved for implementation  
**Date:** 15 October 2026  
**Scope:** Phase 0 foundation; covers baseline requirements only  
**Authority:** Blueprint v0.2 §4 (NFR categories); PRD v1 Draft §11 (observability required before pilot)

> [!NOTE] This document proposes an observability baseline. It does not select specific vendors or commit infrastructure
> spend. Vendor selection follows the hosting/provider validation gate (VG-03). All numeric targets (latency, error rate
> thresholds) marked "candidate" are not approved; they reflect reasonable starting points for discussion.

---

## 1. Principles

1. **Persist first, observe second.** The database is the source of truth. Metrics and logs describe what happened; they
   do not replace durable state or recovery reads.
2. **Structured logs, not console.log.** Every service emits newline-delimited JSON (NDJSON) so logs are parseable by
   any log aggregation platform.
3. **Correlation is mandatory.** A `trace_id` follows every request from the edge through the API and into background
   jobs. Support staff must be able to find all log lines for a given order or payment using a single identifier.
4. **Secrets never appear in logs.** Guest tokens, order-tracking tokens, payment references, and database credentials
   must be redacted at the logger level, not at the call site.
5. **Actionable alerts only.** An alert that fires and cannot trigger a human action is noise. Every alert must have a
   runbook entry.
6. **Measure before adding infrastructure.** Do not add push/realtime, caching layers, or separate observability
   services until a measurement shows it is needed.

---

## 2. Structured logging

### 2.1 Mandatory fields on every log line

```jsonc
{
  "level": "info", // trace | debug | info | warn | error | fatal
  "timestamp": "2026-10-15T04:00:00.000Z", // ISO 8601 UTC
  "service": "api", // api | worker | web (Next.js server)
  "version": "0.0.0", // semantic version of the deployed artifact
  "environment": "staging", // local | staging | production
  "trace_id": "abc123", // propagated from the edge; required on all lines
  "span_id": "def456", // current operation span; required on all lines
  "request_id": "xyz789", // HTTP request ID (API only)
  "message": "order submitted",

  // ─── Business context (where applicable) ──────────────────────────────
  "tenant_id": "t_...", // REQUIRED on tenant-scoped operations; OMIT if not applicable
  "outlet_id": "o_...", // REQUIRED on outlet-scoped operations; OMIT if not applicable
  "order_id": "ord_...", // on order-related log lines
  "bill_id": "bil_...", // on bill-related log lines

  // ─── Error (on ERROR/FATAL only) ──────────────────────────────────────
  "error": {
    "type": "ValidationError",
    "message": "...",
    "stack": "...", // server-side only; never sent to clients
  },
}
```

### 2.2 Redaction rules — absolute

The following values must **never** appear in any log line:

| Category                                     | Examples                                    |
| -------------------------------------------- | ------------------------------------------- |
| Guest session tokens                         | `gs_...` bearer tokens                      |
| Order-tracking tokens                        | `ot_...` tracking credentials               |
| Payment references                           | raw card/UPI reference numbers              |
| Database credentials                         | connection strings, passwords               |
| Any value from a secret environment variable | JWT signing keys, Supabase service-role key |
| Customer optional pickup name                | on any INFO or below level in production    |

Use a redaction plugin applied at the logger transport level (e.g. pino-noir or equivalent). Do not rely on call sites
to remember to omit sensitive values.

### 2.3 Recommended logger

**Proposal:** [pino](https://getpino.io/) for the API and worker. Reasons:

- Low overhead (async write, minimal serialization cost).
- Native JSON output with transport plugin support.
- Active ecosystem with Fastify first-class integration.
- Redaction via `pino-noir` or built-in `redact` option.

Next.js server logs: use the same pino instance wrapped in a thin singleton to avoid introducing a second logger format.

This is a proposal. The specific library is confirmed when VG-03 and VG-05 pass.

---

## 3. Metrics

### 3.1 Mandatory metrics — API service

| Metric name                     | Type      | Labels                        | Description                                                        |
| ------------------------------- | --------- | ----------------------------- | ------------------------------------------------------------------ |
| `http_request_duration_seconds` | Histogram | route, method, status_code    | Time from request received to response sent                        |
| `http_requests_total`           | Counter   | route, method, status_code    | Total HTTP requests                                                |
| `http_request_errors_total`     | Counter   | route, method, error_type     | Client (4xx) and server (5xx) error counts                         |
| `order_transition_total`        | Counter   | from_state, to_state, outcome | Order lifecycle transitions (success / failed)                     |
| `bill_payment_amount_inr_paise` | Histogram | payment_method                | Payment amounts recorded (in paise; no currency conversion needed) |
| `db_query_duration_seconds`     | Histogram | query_name, outcome           | Database query latency                                             |
| `db_pool_active_connections`    | Gauge     | pool                          | Active DB connection count                                         |
| `db_pool_idle_connections`      | Gauge     | pool                          | Idle DB connection count                                           |

### 3.2 Mandatory metrics — Worker service

| Metric name                       | Type      | Labels               | Description                              |
| --------------------------------- | --------- | -------------------- | ---------------------------------------- |
| `job_queue_depth`                 | Gauge     | queue_name           | Number of pending jobs                   |
| `job_processing_duration_seconds` | Histogram | job_type, outcome    | Time to complete a job (success/failure) |
| `job_errors_total`                | Counter   | job_type, error_type | Failed jobs                              |
| `job_retries_total`               | Counter   | job_type             | Jobs that were retried                   |

### 3.3 Business-correctness metrics (required from first vertical slice)

| Metric name                        | Type    | Labels         | Description                                             |
| ---------------------------------- | ------- | -------------- | ------------------------------------------------------- |
| `duplicate_order_rejected_total`   | Counter | reason         | Orders rejected due to duplicate idempotency key        |
| `cross_tenant_access_denied_total` | Counter | endpoint       | Authorization denials on tenant-scoped resources        |
| `exception_record_created_total`   | Counter | exception_type | Manager-exception records created (see DEC-022)         |
| `expiry_enforced_total`            | Counter | order_type     | Orders expired via state-transition database-time check |

### 3.4 Recommended metrics platform

**Proposal:** Prometheus-compatible exposition endpoint (`/metrics`) on the API and worker. Scrape with the hosting
provider's managed Prometheus or a self-hosted Prometheus instance. Visualize with Grafana (managed or self-hosted).

This is not a vendor commitment. The final platform selection follows VG-03.

---

## 4. Distributed tracing

### 4.1 Propagation

- Assign a `trace_id` (W3C TraceContext `traceparent` format) at the load balancer / reverse proxy entry point.
- Propagate the `trace_id` header through all internal HTTP calls.
- Include the `trace_id` in background job records so a job's log lines can be correlated with the API request that
  enqueued it.
- Include the `trace_id` in error responses to clients (but not the stack trace) so support staff can look up the
  server-side trace.

### 4.2 Spans

Instrument the following span boundaries as a minimum:

- HTTP request handler (start → end)
- Database query execution
- External HTTP call (if any)
- Background job processing (start → end)
- Critical domain operation (order-state transition, payment recording)

### 4.3 Recommended tracing library

**Proposal:** OpenTelemetry SDK (`@opentelemetry/sdk-node`) with the Fastify auto-instrumentation plugin. This produces
vendor-neutral traces exportable to any OTLP-compatible backend.

This is not a vendor commitment. The final backend (Jaeger, Tempo, Honeycomb, or a managed OTLP endpoint) is chosen with
VG-03.

---

## 5. Alerting — proposed thresholds (not approved)

The following thresholds are candidates for discussion. They must be reviewed against real pilot workload once Q-060 and
Q-061 are answered.

| Alert                         | Candidate threshold                             | Severity | Runbook entry needed    |
| ----------------------------- | ----------------------------------------------- | -------- | ----------------------- |
| API error rate                | >1% of requests are 5xx over 5 minutes          | Critical | Yes                     |
| API p95 latency               | >2 s for any order-path endpoint over 5 minutes | Warning  | Yes                     |
| Job queue depth               | >100 jobs pending for >5 minutes                | Warning  | Yes                     |
| Job failure rate              | >5 failed jobs per minute over 5 minutes        | Critical | Yes                     |
| DB connection pool exhaustion | Pool utilisation >90% over 2 minutes            | Critical | Yes                     |
| Cross-tenant access denied    | >0 in production                                | Critical | Yes — security incident |
| Duplicate order rejected      | >5 per minute                                   | Warning  | Yes                     |
| Exception record spike        | >10 manager exceptions per hour                 | Warning  | Yes                     |

All alerts must be routed to an on-call channel. No alert should fire silently.

---

## 6. Correlation ID flow (example)

```
Customer browser
  → Load balancer assigns trace_id: "abc123"
  → POST /api/customer/v1/orders
    → Fastify handler (trace_id: abc123, request_id: req-456)
      → Domain: order submission use case
        → DB: INSERT order (trace_id in query comment for DB log correlation)
        → Enqueue job: process-order-confirmation
          → Job record includes trace_id: abc123
      → Response includes trace_id: abc123 in X-Trace-Id header
  → Worker picks up job
    → All log lines include trace_id: abc123
    → Job completes → log: {level: "info", trace_id: "abc123", job_type: "process-order-confirmation", outcome: "success"}
```

Support staff can search any log aggregation tool for `trace_id: abc123` and see the complete path from customer
submission to job completion.

---

## 7. Health endpoints (required from first deployment)

Every service must expose:

| Endpoint            | Purpose                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /health/live`  | Returns 200 if the process is running (Kubernetes liveness probe)                                |
| `GET /health/ready` | Returns 200 only if the service can serve requests (DB connection live, essential config loaded) |
| `GET /metrics`      | Prometheus-format metrics exposition                                                             |

These endpoints must not require authentication.

---

## 8. Environment variable observability hooks

The following environment variables control observability behaviour and must appear in the `infra/env-templates/` files
with placeholder values:

```
# Logging
LOG_LEVEL=info                          # trace|debug|info|warn|error|fatal
LOG_PRETTY_PRINT=false                  # true only in local dev; false in all other envs

# Tracing
OTEL_SERVICE_NAME=asso-api              # service identifier in traces
OTEL_EXPORTER_OTLP_ENDPOINT=           # OTLP endpoint URL (filled per environment)
OTEL_TRACES_SAMPLER=parentbased_always_on   # adjust per workload
OTEL_PROPAGATORS=tracecontext,baggage

# Metrics
METRICS_PORT=9090                       # port for Prometheus scrape endpoint

# Sentry (optional; fill only if using Sentry for error aggregation)
SENTRY_DSN=                            # leave blank if not using Sentry
SENTRY_ENVIRONMENT=staging
```

---

## 9. Migration-review observability hook

When a migration is applied, log a structured event:

```json
{
  "level": "info",
  "message": "database_migration_applied",
  "migration_id": "0001_initial",
  "applied_at": "2026-10-15T04:00:00.000Z",
  "applied_by": "ci/deploy-pipeline",
  "environment": "staging"
}
```

This provides a searchable audit trail of when migrations ran and in which environment.

---

## 10. Open questions for this proposal

| Item                                    | Pending                                                     |
| --------------------------------------- | ----------------------------------------------------------- |
| Log aggregation platform                | Selected with VG-03 (hosting provider)                      |
| Tracing backend                         | Selected with VG-03                                         |
| Metrics storage and dashboards          | Selected with VG-03                                         |
| Alert routing (PagerDuty, Slack, email) | Selected with Q-062 (downtime tolerance and on-call policy) |
| Numeric alert thresholds                | Reviewed against pilot workload (Q-060)                     |
| Sampling rate for production traces     | Agreed after reference workload (Q-060) is known            |
