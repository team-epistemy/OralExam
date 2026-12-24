"""OT-05: the student exam-journey span tree.

Exercises the `_traced` decorator used by the exam handlers together with the
nested gen_ai span and the clarify event, and asserts the exported tree shape:
an `exam.turn` span carrying the turn attributes + clarify event, with the
scoring `gen_ai` CLIENT span nested directly underneath.
"""
import os

os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")
os.environ.setdefault("EPISTEMY_BUCKET", "ci-dummy-bucket")
os.environ.setdefault("AWS_REGION", "us-west-2")

import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind

# http_app pulls in fastapi; the CI unit-tests job installs only the lean
# requirements.txt (no fastapi), so skip this module there rather than error
# the whole collection. It still runs locally and in the full/image env.
pytest.importorskip("fastapi")
from backend.app.http_app import _traced
from backend.observability import (
    add_journey_event,
    configure_tracing,
    gen_ai_span,
    set_journey_attributes,
)


@pytest.fixture()
def spans():
    configure_tracing()
    provider = trace.get_tracer_provider()
    exporter = InMemorySpanExporter()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    exporter.clear()
    yield exporter
    exporter.clear()


def test_exam_turn_span_tree(spans):
    @_traced("exam.turn", {"epistemy.role": "student", "epistemy.turn.index": 2}, kind=SpanKind.SERVER)
    def fake_turn():
        set_journey_attributes(**{"epistemy.session.id": "sess-1"})
        add_journey_event("exam.clarify_requested", **{"epistemy.turn.index": 2})
        with gen_ai_span("claude-sonnet-4-6", system="aws.bedrock"):
            pass
        return "ok"

    assert fake_turn() == "ok"

    finished = spans.get_finished_spans()
    turn = next(s for s in finished if s.name == "exam.turn")
    score = next(s for s in finished if s.name == "chat claude-sonnet-4-6")

    # Attributes set up-front (decorator) and mid-body (set_journey_attributes).
    attrs = dict(turn.attributes)
    assert attrs["epistemy.role"] == "student"
    assert attrs["epistemy.turn.index"] == 2
    assert attrs["epistemy.session.id"] == "sess-1"
    assert turn.kind == SpanKind.SERVER

    # The clarify event is recorded on the turn span.
    assert any(e.name == "exam.clarify_requested" for e in turn.events)

    # The scoring gen_ai span nests directly under the turn span.
    assert score.kind == SpanKind.CLIENT
    assert score.parent is not None
    assert score.parent.span_id == turn.context.span_id


def test_traced_marks_error_and_propagates(spans):
    @_traced("exam.turn")
    def boom():
        raise ValueError("bad answer index")

    with pytest.raises(ValueError):
        boom()

    from opentelemetry.trace import StatusCode
    turn = next(s for s in spans.get_finished_spans() if s.name == "exam.turn")
    assert turn.status.status_code == StatusCode.ERROR
