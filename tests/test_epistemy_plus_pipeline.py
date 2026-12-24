"""Unit tests for the Epistemy+ transcription orchestration (finalize -> transcribe)."""
import pytest

from epistemy_plus.recording import RecordingManifest
from epistemy_plus.pipeline import transcribe_exam, PipelineError
from epistemy_plus.transcription import StubTranscriber, TranscriptSegment, SPEAKER_STUDENT


def _complete_manifest(exam_id="e1", n=3):
    m = RecordingManifest(exam_id=exam_id)
    for i in range(n):
        m.ack(i)
    m.declare_end(n - 1)
    return m


def test_transcribes_a_complete_recording_via_the_adapter():
    audio = "exam-audio/org-1/e1/exam.webm"
    stub = StubTranscriber(scripts={audio: [
        TranscriptSegment("ten mg warfarin", 0.0, 2.0, SPEAKER_STUDENT, 0.9)]})
    out = transcribe_exam(_complete_manifest(), audio, stub,
                          drug_terms=["warfarin"], professor_voice_id="prof-v1")
    assert out.model == "stub"
    assert out.text == "ten mg warfarin"


def test_refuses_a_recording_with_a_missing_chunk():
    m = RecordingManifest(exam_id="e1")
    for i in (0, 2):          # chunk 1 missing
        m.ack(i)
    m.declare_end(2)
    with pytest.raises(PipelineError) as ei:
        transcribe_exam(m, "ref", StubTranscriber())
    assert "missing chunks [1]" in str(ei.value)


def test_refuses_a_recording_with_no_declared_end():
    m = RecordingManifest(exam_id="e1")
    m.ack(0); m.ack(1)        # still "live", no end declared
    with pytest.raises(PipelineError) as ei:
        transcribe_exam(m, "ref", StubTranscriber())
    assert "no end declared" in str(ei.value)


def test_drug_terms_default_to_empty_when_omitted():
    # Must not raise when drug_terms is None; the request just carries no bias terms.
    out = transcribe_exam(_complete_manifest(), "ref", StubTranscriber())
    assert out.model == "stub"


# ── OT-06: the transcription-pipeline span tree ──────────────────────────────
def _span_exporter():
    from opentelemetry import trace
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
    from backend.observability import configure_tracing
    configure_tracing()
    exp = InMemorySpanExporter()
    trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(exp))
    exp.clear()
    return exp


def test_pipeline_emits_consumer_root_with_nested_transcribe_span():
    from opentelemetry.trace import SpanKind
    exp = _span_exporter()
    audio = "a/e1.webm"
    stub = StubTranscriber(scripts={audio: [
        TranscriptSegment("ten mg warfarin", 0.0, 2.0, SPEAKER_STUDENT, 0.9)]})
    transcribe_exam(_complete_manifest(), audio, stub)

    spans = exp.get_finished_spans()
    root = next(s for s in spans if s.name == "plus.transcription.pipeline")
    child = next(s for s in spans if s.name == "transcribe.exam")
    assert root.kind == SpanKind.CONSUMER
    assert dict(root.attributes)["epistemy.exam.id"] == "e1"
    assert dict(root.attributes)["epistemy.turn.count"] == 1
    assert child.parent is not None and child.parent.span_id == root.context.span_id


def test_incomplete_recording_marks_pipeline_span_error():
    from opentelemetry.trace import StatusCode
    exp = _span_exporter()
    m = RecordingManifest(exam_id="e1")
    m.ack(0); m.ack(2); m.declare_end(2)   # chunk 1 missing
    with pytest.raises(PipelineError):
        transcribe_exam(m, "ref", StubTranscriber())
    root = next(s for s in exp.get_finished_spans() if s.name == "plus.transcription.pipeline")
    assert root.status.status_code == StatusCode.ERROR
