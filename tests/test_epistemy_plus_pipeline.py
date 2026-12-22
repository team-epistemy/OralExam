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
