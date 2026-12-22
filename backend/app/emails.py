"""Web-free helpers, importable by unit tests without pulling in FastAPI."""
from __future__ import annotations
import re


def parse_emails(raws) -> list:
    """Unique, lowercased emails from a list that may contain comma/semicolon/
    whitespace-joined strings (so a pasted CSV works even if not pre-split)."""
    out = []
    for raw in raws or []:
        for tok in re.findall(r"[^\s,;]+@[^\s,;]+", raw or ""):
            e = tok.strip().lower().rstrip(".")
            if e and e not in out:
                out.append(e)
    return out


# ── Deadline digest to instructors (P-P-4.2) ────────────────────────────────
# The *content* is pure and unit-tested here. The send path (SES) and the
# deadline-triggered scheduler are net-new infra wired in a deploy PR; this
# module stays import-light (no boto3) so tests need no AWS.

def _pct(x) -> str:
    try:
        return f"{round(float(x) * 100)}%"
    except (TypeError, ValueError):
        return "—"


def build_deadline_digest(assignment_title: str, completed: int, enrolled: int, agg: dict) -> dict:
    """Subject + body for the "your check reached its deadline" instructor email.

    Reports the three things the PRD asks for — completion, class average, and the
    weakest topic — straight off ``aggregate_performance`` output (``agg``). Pure:
    returns ``{subject, body, completion_rate, class_average, weakest}`` with no I/O.

    completion = completed / enrolled, but ONLY when the roster is known and at least
    as large as the completions; otherwise the count stands alone (no "26 of 0 (0%)").
    class_average = mean of per-topic ``avg_mastered`` over topics with enough evidence
    (None when none qualify). weakest = ``agg['gaps'][0]`` when there are gaps, else the
    lowest-mastery topic; None when the class is even or there are no graded topics.
    """
    topics = agg.get("topics") or []

    # A percentage only makes sense with a configured roster that covers the
    # completions. With no roster (0) — e.g. anonymous/demo takers — or more
    # completions than enrolled, report the count alone rather than a broken ratio.
    roster_known = bool(enrolled) and enrolled >= completed
    completion_rate = (completed / enrolled) if roster_known else None

    scored = [t for t in topics if not t.get("low_evidence")]
    avgs = [float(t.get("avg_mastered") or 0.0) for t in scored]
    class_average = (sum(avgs) / len(avgs)) if avgs else None

    gaps = agg.get("gaps") or []
    if gaps:
        weakest = gaps[0]
    elif agg.get("class_even"):
        weakest = None
    elif topics:
        weakest = min(topics, key=lambda t: float(t.get("pct_mastered") or 0.0))
    else:
        weakest = None
    weakest_label = weakest.get("label") if weakest else None

    s = "" if completed == 1 else "s"
    if roster_known:
        subject = f"[{assignment_title}] deadline reached — {completed}/{enrolled} completed"
        completion_line = f"  • Completion: {completed} of {enrolled} students ({_pct(completion_rate)})"
    elif enrolled:
        # More completions than the roster (e.g. unenrolled/demo takers counted).
        subject = f"[{assignment_title}] deadline reached — {completed} completed"
        completion_line = f"  • Completion: {completed} student{s} completed ({enrolled} on the roster)"
    else:
        # No roster configured for the course yet.
        subject = f"[{assignment_title}] deadline reached — {completed} completed"
        completion_line = f"  • Completion: {completed} student{s} completed (class roster not set up yet)"

    lines = [
        f"Your check \"{assignment_title}\" has reached its deadline. Quick summary:",
        "",
        completion_line,
        f"  • Class average: {_pct(class_average) if class_average is not None else 'not enough responses yet'}",
    ]
    if weakest_label:
        lines.append(f"  • Weakest topic: {weakest_label} ({_pct(weakest.get('pct_mastered'))} mastered)")
    elif agg.get("class_even"):
        lines.append("  • No single weak topic — performance is even across topics.")
    else:
        lines.append("  • Weakest topic: not enough graded topics yet.")
    lines += ["", "Open the course dashboard for the full per-topic breakdown."]

    return {
        "subject": subject,
        "body": "\n".join(lines),
        "completion_rate": round(completion_rate, 3) if completion_rate is not None else None,
        "class_average": round(class_average, 3) if class_average is not None else None,
        "weakest": weakest_label,
    }


_REMINDER_LEAD = {"48h": "in about 48 hours", "24h": "in about 24 hours", "2h": "in about 2 hours"}


def build_reminder(assignment_title: str, offset_key: str) -> dict:
    """Subject + body for a pre-deadline student reminder (S-C-3.3). Pure. The lead
    phrasing comes from the offset key ('24h' / '2h'); unknown keys fall back to a
    generic 'soon'."""
    lead = _REMINDER_LEAD.get(offset_key, "soon")
    subject = f"Reminder: \"{assignment_title}\" is due {lead}"
    body = (f"Your check \"{assignment_title}\" is due {lead}.\n\n"
            "If you've started, you can resume where you left off; unsubmitted answers "
            "are saved automatically at the deadline. Open the course to finish.")
    return {"subject": subject, "body": body}


def should_send_deadline_digest(deadline_at, now, notified_at) -> bool:
    """Idempotency + timing guard for the deadline digest (P-P-4.2).

    Send exactly once, only after the deadline has passed. Datetimes are compared
    as-is (callers pass tz-aware UTC). ``deadline_at`` None → never (no deadline set);
    ``notified_at`` set → already sent, skip.
    """
    if deadline_at is None:
        return False
    if notified_at is not None:
        return False
    return now >= deadline_at
