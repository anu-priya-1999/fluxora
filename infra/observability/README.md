# Fluxora Observability Configurations (Pre-AWS)

This directory contains locally verifiable OpenTelemetry Collector, Grafana dashboard, and Prometheus/Grafana-compatible alert rule definitions introduced in Global Step 86:

- `otel-collector-config.yaml` — OTLP receiver (`:4317` gRPC, `:4318` HTTP), `memory_limiter`, high-cardinality attribute stripping (`organizationId`, `userId`), `batch`, and `prometheus` exporter (`:8889`, `add_metric_suffixes: false`).
- `grafana-dashboard.json` — Operational dashboard covering API 5xx & route availability, job queue depth & oldest pending age, worker outcomes & lease loss, read-replica health & lag, DB pool/query latency & routing errors, Redis & S3 errors, rate limiting, and AI gateway.
- `alert-rules.yaml` — Provisional alert rules with minimum-sample protections aligned with `docs/operations/on-call-alerting.md`.

> **Pre-AWS Boundary:** Live OTel Collector, Grafana Cloud, and PagerDuty/Opsgenie deployment remains deferred to the Post-Step-96 AWS Phase (`$0.00` AWS spend).
