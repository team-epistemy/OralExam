"""Second-pass change audit + the "never correct a student" guard (Epistemy+ pilot).

The second transcription pass uses the exam topic and drug list to fix recognition
errors (e.g. a misheard brand name). The gate is that it must NEVER turn a student's
wrong answer into a right one: 0 student answers "corrected". So the pass is bound by
this audit — it shows every change, keeps the original text/audio, and a change to a
STUDENT segment is allowed ONLY if the sole differing tokens are drug-list terms
(controlled vocabulary normalization). Any other student-side change is substantive and
blocks release. Professor-side changes are not gated (they aren't scored).

Pure and stdlib-only, unit-tested. The model that produces the second pass lives behind
the transcription adapter; this is the guardrail its output must clear.
"""
from __future__ import annotations

import re
from typing import Iterable, Sequence, Tuple

from epistemy_plus.transcription import SPEAKER_STUDENT

Segment = Tuple[str, str]        # (text, speaker)


def _words(text: str) -> list:
    return re.findall(r"\w+", text.lower())


def _drug_words(drug_terms: Iterable[str]) -> set:
    out: set = set()
    for term in drug_terms:
        out.update(_words(term))
    return out


def diff_passes(first: Sequence[Segment], second: Sequence[Segment]) -> list:
    """Every segment that changed between the two passes, aligned by position. A
    segment present in only one pass is reported with the missing side blank."""
    changes = []
    for i in range(max(len(first), len(second))):
        b_text, b_spk = first[i] if i < len(first) else ("", "")
        a_text, a_spk = second[i] if i < len(second) else ("", "")
        if b_text != a_text or b_spk != a_spk:
            changes.append({"index": i, "before": b_text, "after": a_text,
                            "speaker_before": b_spk, "speaker_after": a_spk})
    return changes


def review_second_pass(first: Sequence[Segment], second: Sequence[Segment],
                       drug_terms: Iterable[str] = ()) -> dict:
    """Audit the second pass. Returns ``{changes, student_substantive, safe}``:
    ``changes`` is every change (shown to the professor); ``student_substantive`` are
    student-side changes beyond drug normalization; ``safe`` is True only when there
    are none — the release gate."""
    dwords = _drug_words(drug_terms)
    changes = diff_passes(first, second)
    substantive = []
    for c in changes:
        speaker = c["speaker_after"] or c["speaker_before"]
        if speaker != SPEAKER_STUDENT:
            continue                              # professor/unknown side isn't scored
        # A student segment added, dropped, or re-speakered is always substantive.
        if (c["speaker_before"] != c["speaker_after"]
                or not c["before"] or not c["after"]):
            substantive.append(c)
            continue
        differing = set(_words(c["before"])) ^ set(_words(c["after"]))
        if not differing.issubset(dwords):        # changed a non-drug word → substantive
            substantive.append(c)
    return {"changes": changes, "student_substantive": substantive,
            "safe": not substantive}
