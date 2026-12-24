"""Credential-free student join links (S-E-1.1 / STU-1) — pure validation core.

A join link maps one token to one enrolled student in a course. Visiting it opens
that student's REAL check (no Cognito sign-in, no re-registration), so the rule for
"is this link usable right now" is kept pure here and unit-tested; the IO shell in
http_app loads the row, calls this, and maps the status to a response or an exam
session. Web-free, like scheduler.py / performance.py.
"""
from __future__ import annotations


def evaluate_join_link(found: bool, expires_at, now) -> str:
    """Usable status of a join link: 'ok', 'not_found', or 'expired'.

    ``found``: whether a row exists for the token. ``expires_at``: the row's expiry
    (tz-aware UTC) or None for no expiry. ``now``: tz-aware UTC. A link stays usable
    after first use so a student can resume an interrupted check — single-attempt is
    enforced downstream by the exam itself, not here.
    """
    if not found:
        return "not_found"
    if expires_at is not None and expires_at < now:
        return "expired"
    return "ok"
