"""OpenTelemetry tracing foundation (sprint OT-00 / OT-02 / OT-04).

Public surface:
    configure_tracing()        — idempotent global TracerProvider + OTLP export
    instrument_app(app)        — auto-instrument FastAPI + boto/db/http clients
    journey_span(...)          — a domain span with PII-safe, allowlisted attrs
    gen_ai_span(...)           — a GenAI CLIENT span (semconv) around an LLM call
    record_gen_ai_usage(...)   — attach token usage to the active GenAI span
    redact_attributes(...)     — the attribute allowlist filter (unit-tested)
    SpanKind                   — re-exported for callers assigning span kinds
"""
from backend.observability.tracing import (  # noqa: F401
    SpanKind,
    add_journey_event,
    configure_tracing,
    gen_ai_span,
    install_log_correlation,
    instrument_app,
    journey_span,
    record_gen_ai_usage,
    redact_attributes,
    set_journey_attributes,
)
