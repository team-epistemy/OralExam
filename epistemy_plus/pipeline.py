"""Transcription orchestration (Epistemy+ pilot).

The finalize → transcribe step: once a recording is COMPLETE (every chunk present and
the end declared — the no-lost-audio invariant), transcribe the exam audio through the
swappable adapter, biased by the exam's drug list and using the professor's enrolled
voice for the speaker split. Refusing to transcribe a partial recording keeps a dropped
exam from being scored on half its audio. Model-agnostic: the concrete model is whatever
Sprint 0 registers; here we only guard and dispatch.
"""
from __future__ import annotations

from typing import Iterable, Optional

from epistemy_plus.recording import RecordingManifest
from epistemy_plus.transcription import Transcriber, TranscriptionRequest, TranscriptionResult


class PipelineError(Exception):
    """Refused to run — e.g. the recording is not yet complete."""


def transcribe_exam(manifest: RecordingManifest, audio_ref: str, transcriber: Transcriber,
                    drug_terms: Optional[Iterable[str]] = None,
                    professor_voice_id: str = "") -> TranscriptionResult:
    """Transcribe a COMPLETE recording. ``audio_ref`` is the assembled exam audio the
    adapter reads. Raises PipelineError if the recording is still missing chunks or has
    no declared end, so a partial exam is never transcribed (and never scored)."""
    if not manifest.is_complete():
        missing = manifest.missing()
        detail = (f"missing chunks {missing}" if missing else "no end declared")
        raise PipelineError(f"recording {manifest.exam_id} is not complete ({detail})")
    req = TranscriptionRequest(
        audio_ref=audio_ref,
        drug_terms=list(drug_terms or []),
        professor_voice_id=professor_voice_id,
    )
    return transcriber.transcribe(req)
