"""Deadline-scheduler PLANNER (P-P-4.2 / S-C-3.2 / S-C-3.3) — the pure decision core.

Given the current time and a snapshot of assignments-with-deadlines, their active
sessions, and which reminders have already gone out, decide WHAT must happen:
  - which instructor deadline digests to send (and mark notified),
  - which in-flight sessions to auto-submit (the deadline passed while open),
  - which per-student reminders to send (a fixed offset before the deadline).

This module is web-free and deterministic (import-light, unit-tested), like
performance.py / emails.py / gap_notes.py. The IO shell — the periodic trigger,
the email send path, and the DB reads/writes — lives outside it and is wired in a
deploy PR (see docs/deadline-scheduler-design.md). Keeping the decision pure means
the "send exactly once / submit exactly once" logic is asserted in tests, not in
infra. Datetimes are compared as-is; callers pass tz-aware UTC.
"""
from __future__ import annotations

from datetime import timedelta
from typing import Iterable

# Reminders fire this long before the deadline. Keys are stable labels used for the
# per-(assignment, recipient, offset) idempotency marker, so renaming them resends.
# The 48h reminder is P-P-4.3 (nudge students who have not completed yet); the IO
# shell narrows each assignment's recipients to non-completers before planning.
DEFAULT_REMINDER_OFFSETS = {"48h": timedelta(hours=48),
                            "24h": timedelta(hours=24),
                            "2h": timedelta(hours=2)}


def plan_deadline_actions(now, assignments: Iterable[dict], active_sessions: Iterable[dict],
                          reminders_sent, offsets: dict | None = None) -> dict:
    """Decide the deadline-driven actions due at ``now`` (pure).

    ``assignments``: ``{id, deadline_at, notified_at, recipients}`` — recipients are
        the student identifiers to remind (enrolled roster). deadline_at None → the
        assignment has no deadline and is skipped entirely.
    ``active_sessions``: ``{assignment_id, session_id}`` — sessions still open.
    ``reminders_sent``: a set/collection of ``(assignment_id, recipient, offset_key)``
        tuples already sent (the idempotency ledger).
    ``offsets``: ``{label: timedelta}`` reminder lead times (default 48h, 24h, 2h).

    Returns ``{digests, auto_submits, reminders}``:
      - ``digests``: assignment ids whose deadline has passed and were never notified.
      - ``auto_submits``: session ids whose assignment deadline has passed.
      - ``reminders``: ``{assignment_id, recipient, offset_key}`` due now and not yet sent
        (deadline not yet passed; the lead-time threshold has been crossed).
    """
    offsets = offsets or DEFAULT_REMINDER_OFFSETS
    sent = set(reminders_sent or ())

    passed_ids = set()
    digests, reminders = [], []
    for a in assignments:
        dl = a.get("deadline_at")
        if dl is None:
            continue
        if now >= dl:
            passed_ids.add(a["id"])
            if a.get("notified_at") is None:
                digests.append(a["id"])
            continue  # past the deadline → reminders no longer make sense
        # Before the deadline: a reminder is due once `now` crosses deadline-offset.
        for key, lead in offsets.items():
            if now >= dl - lead:
                for r in (a.get("recipients") or []):
                    if (a["id"], r, key) not in sent:
                        reminders.append({"assignment_id": a["id"], "recipient": r, "offset_key": key})

    auto_submits = [s["session_id"] for s in active_sessions
                    if s.get("assignment_id") in passed_ids]

    return {"digests": digests, "auto_submits": auto_submits, "reminders": reminders}
