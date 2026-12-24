"""OpenTelemetry tracing: provider setup, auto-instrumentation, domain spans.

Conforms to the OpenTelemetry tracing spec and semantic conventions:
  - one root span per journey (no parent), children per step;
  - span kind assigned deliberately (SERVER/CLIENT/INTERNAL/PRODUCER/CONSUMER);
  - status ERROR + an `exception` event on any caught failure;
  - W3C Trace Context propagation (the SDK default propagator);
  - GenAI semantic conventions on every LLM call.

Privacy (sprint OT-02): no PII and no model input/output text ever reaches a
span. Domain attributes go through `journey_span`, which drops any key not on the
allowlist and any over-long string value *before* it is set on the span — so an
exported span cannot carry an answer, transcript, email, or name.
"""
from __future__ import annotations

import logging
import os
from contextlib import contextmanager
from typing import Any, Iterator, Mapping, Optional, Sequence

from opentelemetry import trace
from opentelemetry.trace import SpanKind, Status, StatusCode

logger = logging.getLogger(__name__)

# ── Attribute allowlist (OT-02) ──────────────────────────────────────────────
# Low-cardinality business identifiers and the GenAI semconv keys. Anything not
# listed here is dropped. IDs and enums only — never free text.
ALLOWED_ATTR_KEYS: frozenset[str] = frozenset({
    "epistemy.role",
    "epistemy.course.id",
    "epistemy.exam.id",
    "epistemy.assignment.id",
    "epistemy.session.id",
    "epistemy.turn.index",
    "epistemy.turn.count",
    "epistemy.question.id",
    "epistemy.question.topic",
    "epistemy.subtopic",
    "epistemy.score.band",
    "epistemy.score.overall",
    "epistemy.gate.threshold",
    "epistemy.gate.passed",
    "epistemy.chunk.index",
    "epistemy.accuracy.recall",
    # GenAI semantic conventions (experimental — pin the semconv version in CI).
    "gen_ai.system",
    "gen_ai.operation.name",
    "gen_ai.request.model",
    "gen_ai.request.max_tokens",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.output_tokens",
    "gen_ai.response.finish_reasons",
})
# Namespaces whose keys are all allowlisted (kept in sync with the sprint doc).
ALLOWED_ATTR_PREFIXES: tuple[str, ...] = ("epistemy.", "gen_ai.")
# A hard ceiling on string values: domain attrs are IDs/enums, so anything long
# is almost certainly free text that slipped through — drop it defensively.
MAX_ATTR_STR = 128

_AttrValue = Any
_CONFIGURED = False


def redact_attributes(attrs: Optional[Mapping[str, _AttrValue]]) -> dict[str, _AttrValue]:
    """Return only the allowlisted, non-free-text attributes.

    Drops any key not on the allowlist (both exact keys and the allowlisted
    namespaces are honoured) and any string value longer than ``MAX_ATTR_STR``.
    This is the single enforcement point that keeps PII and model text off spans.
    """
    if not attrs:
        return {}
    out: dict[str, _AttrValue] = {}
    for key, value in attrs.items():
        if value is None:
            continue
        allowed = key in ALLOWED_ATTR_KEYS or any(key.startswith(p) for p in ALLOWED_ATTR_PREFIXES)
        if not allowed:
            continue
        if isinstance(value, str) and len(value) > MAX_ATTR_STR:
            logger.debug("otel: dropping over-long attribute %s (%d chars)", key, len(value))
            continue
        out[key] = value
    return out


# ── Provider / exporter setup (OT-00) ────────────────────────────────────────
def configure_tracing(settings: Any = None, *, force: bool = False) -> bool:
    """Install the global TracerProvider. Idempotent.

    Exports via OTLP/HTTP when ``OTEL_EXPORTER_OTLP_ENDPOINT`` is set (the
    deployed task sets it to the ADOT collector); otherwise no exporter is
    attached and spans are created but not shipped — safe for local/dev and
    tests, which install their own in-memory provider instead.
    """
    global _CONFIGURED
    if _CONFIGURED and not force:
        return True

    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    resource = Resource.create({
        "service.name": os.getenv("OTEL_SERVICE_NAME", "epistemy-oralexam"),
        "service.namespace": "epistemy",
        "service.version": os.getenv("EPISTEMY_GIT_SHA", "dev"),
        "deployment.environment.name": os.getenv("EPISTEMY_ENV", "dev"),
    })
    # X-Ray needs the trace id's first 32 bits to be a recent epoch timestamp,
    # so use the AWS X-Ray id generator when available (OT-01). It still emits a
    # valid 128-bit W3C id, so propagation stays vendor-neutral and this is
    # harmless on other backends (e.g. a future GCP Cloud Trace). Soft-imported
    # so lean installs/tests without the aws extension fall back to the default.
    id_gen = _xray_id_generator()
    provider = (TracerProvider(resource=resource, id_generator=id_gen)
                if id_gen else TracerProvider(resource=resource))

    if os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
        try:
            from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
            provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
            logger.info("otel: OTLP span export enabled")
        except Exception as exc:  # pragma: no cover - exporter is runtime-only
            logger.warning("otel: OTLP exporter unavailable (%s); spans not exported", exc)

    trace.set_tracer_provider(provider)
    _CONFIGURED = True
    return True


def _xray_id_generator():
    """AWS X-Ray-compatible id generator, or None if the extension isn't installed."""
    try:
        from opentelemetry.sdk.extension.aws.trace import AwsXRayIdGenerator
        return AwsXRayIdGenerator()
    except Exception:  # pragma: no cover - extension is runtime-only
        return None


def instrument_app(app: Any) -> None:
    """Auto-instrument the FastAPI app and the outbound clients it uses.

    Each instrumentation is optional: the packages ship only in the deployed
    image (see requirements-otel.txt), so a missing one is logged and skipped
    rather than raised — tests and lean installs still import this module.
    """
    _try_instrument(
        "opentelemetry.instrumentation.fastapi", "FastAPIInstrumentor",
        lambda cls: cls().instrument_app(app),
    )
    _try_instrument(
        "opentelemetry.instrumentation.botocore", "BotocoreInstrumentor",
        lambda cls: cls().instrument(),
    )
    _try_instrument(
        "opentelemetry.instrumentation.psycopg2", "Psycopg2Instrumentor",
        lambda cls: cls().instrument(),
    )
    _try_instrument(
        "opentelemetry.instrumentation.requests", "RequestsInstrumentor",
        lambda cls: cls().instrument(),
    )


def _try_instrument(module: str, cls_name: str, apply) -> None:
    try:
        import importlib
        cls = getattr(importlib.import_module(module), cls_name)
        apply(cls)
        logger.info("otel: instrumented %s", cls_name)
    except Exception as exc:  # pragma: no cover - runtime-only packages
        logger.info("otel: %s not applied (%s)", cls_name, exc)


def _tracer():
    return trace.get_tracer("epistemy.journey")


# ── Domain spans ─────────────────────────────────────────────────────────────
@contextmanager
def journey_span(
    name: str,
    kind: SpanKind = SpanKind.INTERNAL,
    attributes: Optional[Mapping[str, _AttrValue]] = None,
) -> Iterator[Any]:
    """Start a domain span with PII-safe attributes.

    ``name`` must be low-cardinality (no IDs interpolated — IDs go in
    attributes). Attributes are redacted before they touch the span. On an
    exception the span is marked ERROR with an `exception` event, then the
    exception re-raises.
    """
    attrs = redact_attributes(attributes)
    _add_index_aliases(attrs)
    span = _tracer().start_span(name, kind=kind, attributes=attrs)
    try:
        with trace.use_span(span, end_on_exit=True, record_exception=True, set_status_on_exception=True):
            yield span
    except Exception:
        # use_span already recorded the exception + set ERROR status.
        raise


# X-Ray can't filter an annotation key containing dots, so for the fields the
# admin Traces page searches we also emit a dot-free alias and index THAT
# (indexed_attributes in the collector). Keep in sync with infra/ecs.py.
_INDEX_ALIASES = {"epistemy.session.id": "epistemy_session_id"}


def _add_index_aliases(attrs: dict) -> None:
    for dotted, alias in _INDEX_ALIASES.items():
        if dotted in attrs:
            attrs[alias] = attrs[dotted]


def set_journey_attributes(**attributes: _AttrValue) -> None:
    """Set additional allowlisted attributes on the currently active span."""
    span = trace.get_current_span()
    attrs = redact_attributes(attributes)
    _add_index_aliases(attrs)
    for key, value in attrs.items():
        span.set_attribute(key, value)


def add_journey_event(name: str, **attributes: _AttrValue) -> None:
    """Add a timestamped event (with redacted attributes) to the active span.

    Use for singular moments where the *timestamp* matters — a state change, a
    clarifying question — rather than steady-state attributes.
    """
    trace.get_current_span().add_event(name, attributes=redact_attributes(attributes))


# ── Trace ↔ log correlation (OT-13) ──────────────────────────────────────────
class _TraceContextFilter(logging.Filter):
    """Stamp every log record with the active trace/span id, so a log line links
    to its trace. Always sets the fields (``0`` when there's no active span) so a
    formatter referencing them never raises — works with or without an exporter."""

    def filter(self, record: logging.LogRecord) -> bool:
        ctx = trace.get_current_span().get_span_context()
        record.otelTraceID = format(ctx.trace_id, "032x") if ctx and ctx.trace_id else "0"
        record.otelSpanID = format(ctx.span_id, "016x") if ctx and ctx.span_id else "0"
        return True


def install_log_correlation() -> None:
    """Attach the trace-context filter to the root logger's handlers (OT-13).

    Call after logging is configured. Idempotent — re-adding is a no-op because we
    skip handlers that already carry the filter.
    """
    root = logging.getLogger()
    for handler in root.handlers:
        if not any(isinstance(f, _TraceContextFilter) for f in handler.filters):
            handler.addFilter(_TraceContextFilter())


@contextmanager
def gen_ai_span(
    model: str,
    system: str = "aws.bedrock",
    operation: str = "chat",
    max_tokens: Optional[int] = None,
) -> Iterator[Any]:
    """A GenAI CLIENT span around one LLM call (OT-04).

    Span name follows the semconv recommendation ``{operation} {model}``. On
    failure the span is ERROR — the signal that would have surfaced the
    2026-09-18 silent key outage.
    """
    attrs: dict[str, _AttrValue] = {
        "gen_ai.system": system,
        "gen_ai.operation.name": operation,
        "gen_ai.request.model": model,
    }
    if max_tokens is not None:
        attrs["gen_ai.request.max_tokens"] = max_tokens
    with journey_span(f"{operation} {model}", kind=SpanKind.CLIENT, attributes=attrs) as span:
        yield span


def record_gen_ai_usage(
    input_tokens: Optional[int] = None,
    output_tokens: Optional[int] = None,
    finish_reasons: Optional[Sequence[str]] = None,
) -> None:
    """Attach token usage / finish reasons to the active GenAI span."""
    span = trace.get_current_span()
    if input_tokens is not None:
        span.set_attribute("gen_ai.usage.input_tokens", int(input_tokens))
    if output_tokens is not None:
        span.set_attribute("gen_ai.usage.output_tokens", int(output_tokens))
    if finish_reasons:
        span.set_attribute("gen_ai.response.finish_reasons", list(finish_reasons))


__all__ = [
    "SpanKind",
    "Status",
    "StatusCode",
    "configure_tracing",
    "instrument_app",
    "journey_span",
    "set_journey_attributes",
    "add_journey_event",
    "install_log_correlation",
    "gen_ai_span",
    "record_gen_ai_usage",
    "redact_attributes",
]
