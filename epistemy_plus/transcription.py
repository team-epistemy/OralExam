"""Swappable transcription adapter (Epistemy+ pilot).

The speech model is Sprint 0's biggest unknown — AssemblyAI, Speechmatics, an open
model, all bake-off on our own 20 mock recordings before any product code commits to
one. So transcription sits behind this adapter: product code depends only on the
`Transcriber` protocol and never on a vendor SDK. The chosen model is selected by
name at wiring time; adding one is a new class + a registry entry, no caller changes.

Each call is biased by the exam's drug list (the gate is ≥95% drug-name accuracy after
a second pass) and must tell the professor and student apart — speaker labels come from
the professor's enrolled voice plus the question timer, never a per-student voiceprint.

Web-free and dependency-light so the contract and the stub are unit-tested; real
adapters live in their own modules and are imported lazily by `get_transcriber`.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable


# Speaker is resolved to a role, not an identity — only the professor's voice is enrolled.
SPEAKER_PROFESSOR = "professor"
SPEAKER_STUDENT = "student"
SPEAKER_UNKNOWN = "unknown"


@dataclass
class TranscriptSegment:
    """One contiguous utterance. ``start``/``end`` are seconds from the clip start;
    ``confidence`` is 0..1; ``speaker`` is one of the SPEAKER_* roles."""
    text: str
    start: float
    end: float
    speaker: str = SPEAKER_UNKNOWN
    confidence: float = 1.0


@dataclass
class TranscriptionResult:
    """A transcript plus the signals the scoring and review steps need: per-segment
    speaker + confidence, and the model that produced it (so a swap is auditable)."""
    segments: list = field(default_factory=list)
    model: str = ""

    @property
    def text(self) -> str:
        return " ".join(s.text for s in self.segments).strip()

    def by_speaker(self, speaker: str) -> str:
        return " ".join(s.text for s in self.segments if s.speaker == speaker).strip()


@dataclass
class TranscriptionRequest:
    """Inputs for one transcription. ``audio_ref`` is a storage key / URI the adapter
    reads; ``drug_terms`` biases recognition toward the exam's drug list; ``language``
    defaults to English. The professor's enrolled-voice id enables the speaker split."""
    audio_ref: str
    drug_terms: list = field(default_factory=list)
    language: str = "en"
    professor_voice_id: str = ""


@runtime_checkable
class Transcriber(Protocol):
    """The one surface product code depends on. Implementations wrap a hosted or
    self-hosted model; all biasing/speaker config travels in the request."""

    name: str

    def transcribe(self, req: TranscriptionRequest) -> TranscriptionResult: ...


class StubTranscriber:
    """Deterministic, dependency-free transcriber for tests and local dev before a
    model is chosen in Sprint 0. Echoes a scripted transcript if one is provided for
    the audio_ref, else emits a single empty-confidence segment. Never hits a network."""

    name = "stub"

    def __init__(self, scripts: dict | None = None):
        # {audio_ref: [TranscriptSegment, ...]} — lets tests pin exact output.
        self._scripts = scripts or {}

    def transcribe(self, req: TranscriptionRequest) -> TranscriptionResult:
        segs = self._scripts.get(req.audio_ref)
        if segs is None:
            segs = [TranscriptSegment(text="", start=0.0, end=0.0,
                                      speaker=SPEAKER_UNKNOWN, confidence=0.0)]
        return TranscriptionResult(segments=list(segs), model=self.name)


# name -> zero-arg (or settings-arg) factory. Real adapters register lazily so the
# bake-off winner is a one-line addition and importing this module pulls in no SDK.
_REGISTRY: dict = {"stub": lambda settings=None: StubTranscriber()}


def register_transcriber(name: str, factory) -> None:
    """Register a transcriber factory under ``name`` (idempotent-overwrite)."""
    _REGISTRY[name] = factory


def get_transcriber(name: str, settings=None) -> Transcriber:
    """Build the transcriber chosen for the pilot. Raises if ``name`` is unknown so a
    typo fails loudly at startup, not silently mid-exam."""
    try:
        factory = _REGISTRY[name]
    except KeyError:
        raise ValueError(f"unknown transcriber {name!r}; registered: {sorted(_REGISTRY)}")
    return factory(settings)
