"""Unit tests for the Epistemy+ swappable transcription adapter."""
import pytest

from epistemy_plus.transcription import (
    TranscriptSegment, TranscriptionResult, TranscriptionRequest,
    StubTranscriber, Transcriber, get_transcriber, register_transcriber,
    SPEAKER_PROFESSOR, SPEAKER_STUDENT,
)


def test_result_text_and_by_speaker_split():
    res = TranscriptionResult(segments=[
        TranscriptSegment("What is the mechanism of warfarin?", 0.0, 2.0, SPEAKER_PROFESSOR, 0.98),
        TranscriptSegment("It inhibits vitamin K epoxide reductase.", 2.0, 5.0, SPEAKER_STUDENT, 0.91),
    ], model="stub")
    assert res.text.startswith("What is the mechanism")
    assert res.by_speaker(SPEAKER_PROFESSOR) == "What is the mechanism of warfarin?"
    assert res.by_speaker(SPEAKER_STUDENT) == "It inhibits vitamin K epoxide reductase."


def test_stub_echoes_a_scripted_transcript_for_an_audio_ref():
    segs = [TranscriptSegment("digoxin toxicity", 0.0, 1.5, SPEAKER_STUDENT, 0.88)]
    stub = StubTranscriber(scripts={"s3://exam/e1/a1.webm": segs})
    out = stub.transcribe(TranscriptionRequest(audio_ref="s3://exam/e1/a1.webm",
                                               drug_terms=["digoxin"]))
    assert out.model == "stub"
    assert out.text == "digoxin toxicity"
    assert out.segments[0].speaker == SPEAKER_STUDENT


def test_stub_emits_empty_low_confidence_segment_for_unknown_audio():
    out = StubTranscriber().transcribe(TranscriptionRequest(audio_ref="missing"))
    assert out.text == ""
    assert out.segments[0].confidence == 0.0


def test_stub_satisfies_the_transcriber_protocol():
    assert isinstance(StubTranscriber(), Transcriber)


def test_registry_builds_stub_and_rejects_unknown_names():
    assert get_transcriber("stub").name == "stub"
    with pytest.raises(ValueError):
        get_transcriber("assemblyai")        # not registered until Sprint 0 picks it


def test_a_new_model_plugs_in_via_the_registry_with_no_caller_change():
    class FakeMedical:
        name = "fake-medical"
        def transcribe(self, req):
            return TranscriptionResult(
                segments=[TranscriptSegment("ok", 0.0, 1.0)], model=self.name)
    register_transcriber("fake-medical", lambda settings=None: FakeMedical())
    t = get_transcriber("fake-medical")
    assert t.name == "fake-medical"
    assert t.transcribe(TranscriptionRequest(audio_ref="x")).model == "fake-medical"
