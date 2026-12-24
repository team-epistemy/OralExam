"""Professor-first review guards (Epistemy+ pilot).

Two hard guarantees the pilot rides on, both model-agnostic — they constrain whatever
the scorer produces, so they hold no matter which model Sprint 0 picks:

  - Shadow mode: no AI output is shown until the professor's own grade is in, so a bug
    can never nudge a grade. (Go/no-go: AI hidden until grades in.)
  - Quote grounding: a scoring suggestion is shown only if it carries a verbatim quote
    from the transcript; an ungrounded suggestion is suppressed, never shown.
    (Go/no-go: 0 suggestions without a matching quote.)

Pure and stdlib-only, unit-tested. The scorer and the rubric live behind their own
interface (Sprint 3); this is the gate every suggestion must pass before a professor
sees it.
"""
from __future__ import annotations

import re
from typing import Sequence

from backend.observability import journey_span


def _normalize(text: str) -> str:
    # Case- and whitespace-insensitive; keep word characters and spaces so punctuation
    # differences don't defeat an otherwise-verbatim quote.
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text.lower())).strip()


def quote_grounded(quote: str, transcript_text: str) -> bool:
    """True iff ``quote`` appears verbatim in the transcript (normalized case/space/
    punctuation). An empty quote is never grounded — a suggestion must cite something."""
    q = _normalize(quote)
    if not q:
        return False
    return q in _normalize(transcript_text)


def grounded_suggestions(suggestions: Sequence[dict], transcript_text: str) -> dict:
    """Split scorer suggestions into those a professor may see and those suppressed.
    Each suggestion is a dict with a ``quote`` field; only grounded ones are shown.
    Returns ``{"shown": [...], "suppressed": [...]}`` — suppressed is for the audit log,
    never the UI."""
    # OT-10: the grounding step of the plus.review journey (counts only on the span;
    # never the quote/transcript text).
    with journey_span("review.suggestions"):
        shown, suppressed = [], []
        for s in suggestions:
            (shown if quote_grounded(s.get("quote", ""), transcript_text) else suppressed).append(s)
        return {"shown": shown, "suppressed": suppressed}


def reveal_when_graded(professor_graded: bool, ai_output):
    """Shadow-mode gate: return the AI output only once the professor's grade is in,
    else a hidden marker. One choke point so no screen can leak a suggestion early."""
    if not professor_graded:
        return {"hidden": True, "reason": "shadow_mode: professor grade not yet submitted"}
    return ai_output
