"""Transcription accuracy measurement (Epistemy+ pilot).

The build script that scores a model's transcript against a hand transcript on every
build and in the Sprint-0 bake-off. It instruments two go/no-go gates:

  - drug names right  >= 95%  (recall of the exam's drug terms vs the hand transcript)
  - words to the right speaker >= 95%  (speaker agreement on correctly-transcribed words)

Pure and dependency-light (stdlib only) so it runs anywhere and is unit-tested. Segments
are plain ``(text, speaker)`` tuples — the shape TranscriptionResult already exposes.
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Iterable, Sequence, Tuple

Segment = Tuple[str, str]        # (text, speaker)
GATE = 0.95


def _term_pattern(term: str) -> re.Pattern:
    # Whole-word (phrase) match, case-insensitive; collapses internal whitespace so a
    # multi-word drug like "sodium bicarbonate" matches regardless of spacing.
    words = [re.escape(w) for w in term.lower().split()]
    return re.compile(r"\b" + r"\s+".join(words) + r"\b", re.IGNORECASE)


def _count(text: str, term: str) -> int:
    return len(_term_pattern(term).findall(text))


def drug_term_recall(reference_text: str, hypothesis_text: str,
                     drug_terms: Iterable[str]) -> dict:
    """Of the drug-term mentions in the hand transcript, how many the model also got.
    Only terms that actually appear in the reference are measured (recall, not precision);
    recall is 1.0 when the reference mentions no drug. ``missed`` lists terms the model
    under-counted — the ones to add to the custom word list."""
    total = found = 0
    per_term: dict = {}
    missed: list = []
    for term in drug_terms:
        ref_n = _count(reference_text, term)
        if ref_n == 0:
            continue
        got = min(ref_n, _count(hypothesis_text, term))
        total += ref_n
        found += got
        per_term[term] = {"reference": ref_n, "found": got}
        if got < ref_n:
            missed.append(term)
    recall = (found / total) if total else 1.0
    return {"total": total, "found": found, "recall": round(recall, 4),
            "missed": missed, "per_term": per_term}


def _tokens(segments: Sequence[Segment]) -> list:
    out = []
    for text, speaker in segments:
        for word in re.findall(r"\w+", text.lower()):
            out.append((word, speaker))
    return out


def speaker_accuracy(reference_segments: Sequence[Segment],
                     hypothesis_segments: Sequence[Segment]) -> dict:
    """Share of correctly-transcribed words that the model gave to the right speaker.
    The two token streams are aligned (difflib); only the words that line up — i.e. were
    transcribed correctly — are scored for speaker, isolating speaker error from word
    error. Accuracy is 1.0 when nothing aligns (nothing to attribute)."""
    ref = _tokens(reference_segments)
    hyp = _tokens(hypothesis_segments)
    sm = SequenceMatcher(a=[w for w, _ in ref], b=[w for w, _ in hyp], autojunk=False)
    matched = correct = 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                matched += 1
                if ref[i1 + k][1] == hyp[j1 + k][1]:
                    correct += 1
    accuracy = (correct / matched) if matched else 1.0
    return {"matched": matched, "correct": correct, "accuracy": round(accuracy, 4)}


def accuracy_report(reference_segments: Sequence[Segment],
                    hypothesis_segments: Sequence[Segment],
                    drug_terms: Iterable[str], gate: float = GATE) -> dict:
    """Both gates in one report, with pass/fail at ``gate`` (default 0.95)."""
    ref_text = " ".join(t for t, _ in reference_segments)
    hyp_text = " ".join(t for t, _ in hypothesis_segments)
    drugs = drug_term_recall(ref_text, hyp_text, drug_terms)
    spk = speaker_accuracy(reference_segments, hypothesis_segments)
    passes_drug = drugs["recall"] >= gate
    passes_speaker = spk["accuracy"] >= gate
    return {
        "drug_name_recall": drugs,
        "speaker_accuracy": spk,
        "gate": gate,
        "passes_drug_gate": passes_drug,
        "passes_speaker_gate": passes_speaker,
        "pass": passes_drug and passes_speaker,
    }
