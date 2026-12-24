"""Tracing foundation tests (sprint OT-02 / OT-04).

Proves the privacy guarantee — answer text / email / transcript never reach an
exported span — and the GenAI span shape, using an in-memory exporter attached
to the live provider.
"""
import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind, StatusCode

from backend.observability import (
    configure_tracing,
    gen_ai_span,
    journey_span,
    record_gen_ai_usage,
    redact_attributes,
)


@pytest.fixture()
def spans():
    """An in-memory exporter attached to the active SDK provider, cleared per test."""
    configure_tracing()  # idempotent; guarantees an SDK TracerProvider is installed
    provider = trace.get_tracer_provider()
    exporter = InMemorySpanExporter()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    exporter.clear()
    yield exporter
    exporter.clear()


# ── redact_attributes (OT-02) ────────────────────────────────────────────────
def test_redact_keeps_allowlisted_drops_everything_else():
    out = redact_attributes({
        "epistemy.role": "student",
        "epistemy.exam.id": "exam-123",
        "gen_ai.request.model": "claude-sonnet-4-6",
        "student.answer.text": "the time value of money means...",  # PII-ish free text
        "user.email": "abhi@berkeley.edu",                          # PII
        "random.key": "x",                                          # not allowlisted
    })
    assert out == {
        "epistemy.role": "student",
        "epistemy.exam.id": "exam-123",
        "gen_ai.request.model": "claude-sonnet-4-6",
    }


def test_redact_drops_overlong_strings_on_allowlisted_keys():
    out = redact_attributes({"epistemy.question.topic": "x" * 500})
    assert out == {}  # even an allowlisted key can't carry a 500-char blob


def test_redact_handles_none_and_empty():
    assert redact_attributes(None) == {}
    assert redact_attributes({"epistemy.role": None}) == {}


# ── journey_span: PII never reaches an exported span (OT-02 acceptance) ───────
def test_journey_span_exports_only_allowlisted_attributes(spans):
    with journey_span(
        "student.exam_session",
        kind=SpanKind.SERVER,
        attributes={
            "epistemy.role": "student",
            "epistemy.exam.id": "exam-9",
            "student.answer.text": "a full spoken answer that must never be exported",
            "user.email": "abhi@berkeley.edu",
        },
    ):
        pass

    exported = [s for s in spans.get_finished_spans() if s.name == "student.exam_session"]
    assert len(exported) == 1
    attrs = dict(exported[0].attributes)
    assert attrs == {"epistemy.role": "student", "epistemy.exam.id": "exam-9"}
    # Belt-and-braces: no value anywhere contains the sensitive strings.
    blob = repr(attrs)
    assert "berkeley.edu" not in blob and "spoken answer" not in blob
    assert exported[0].kind == SpanKind.SERVER


def test_journey_span_marks_error_status_and_records_exception(spans):
    with pytest.raises(ValueError):
        with journey_span("answer.score"):
            raise ValueError("boom")

    span = next(s for s in spans.get_finished_spans() if s.name == "answer.score")
    assert span.status.status_code == StatusCode.ERROR
    assert any(e.name == "exception" for e in span.events)


# ── gen_ai_span (OT-04) ──────────────────────────────────────────────────────
def test_gen_ai_span_has_semconv_attrs_kind_and_usage(spans):
    with gen_ai_span("claude-sonnet-4-6", system="aws.bedrock", max_tokens=4000):
        record_gen_ai_usage(input_tokens=1200, output_tokens=350, finish_reasons=["end_turn"])

    span = next(s for s in spans.get_finished_spans() if s.name == "chat claude-sonnet-4-6")
    assert span.kind == SpanKind.CLIENT
    attrs = dict(span.attributes)
    assert attrs["gen_ai.system"] == "aws.bedrock"
    assert attrs["gen_ai.operation.name"] == "chat"
    assert attrs["gen_ai.request.model"] == "claude-sonnet-4-6"
    assert attrs["gen_ai.request.max_tokens"] == 4000
    assert attrs["gen_ai.usage.input_tokens"] == 1200
    assert attrs["gen_ai.usage.output_tokens"] == 350
    assert list(attrs["gen_ai.response.finish_reasons"]) == ["end_turn"]


def test_gen_ai_span_errors_on_llm_failure(spans):
    """A failing LLM call yields an ERROR gen_ai span — the 2026-09-18 signal."""
    with pytest.raises(RuntimeError):
        with gen_ai_span("claude-sonnet-4-6"):
            raise RuntimeError("invalid api key")

    span = next(s for s in spans.get_finished_spans() if s.name == "chat claude-sonnet-4-6")
    assert span.status.status_code == StatusCode.ERROR


def test_session_id_gets_a_dotfree_index_alias(spans):
    # X-Ray can't filter dotted annotation keys, so a dot-free alias is emitted.
    with journey_span("exam.turn", attributes={"epistemy.session.id": "sess-xyz"}):
        pass
    span = next(s for s in spans.get_finished_spans() if s.name == "exam.turn")
    attrs = dict(span.attributes)
    assert attrs["epistemy.session.id"] == "sess-xyz"
    assert attrs["epistemy_session_id"] == "sess-xyz"   # the indexed alias
