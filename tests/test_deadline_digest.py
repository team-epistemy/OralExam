"""Unit tests for the deadline-digest content + idempotency rule (P-P-4.2).

The send path (SES) and scheduler are infra wired in a deploy PR; here we pin the
pure, unit-testable core: the digest subject/body and when it is allowed to send.
"""
from datetime import datetime, timedelta, timezone

from backend.app.emails import build_deadline_digest, should_send_deadline_digest, build_reminder


def test_reminder_lead_phrasing_by_offset():
    assert "24 hours" in build_reminder("Midterm", "24h")["subject"]
    assert "2 hours" in build_reminder("Midterm", "2h")["subject"]
    assert "Midterm" in build_reminder("Midterm", "2h")["body"]
    # unknown offset degrades to a generic 'soon', never crashes
    assert "soon" in build_reminder("X", "weird")["subject"]


def _agg(topics, gaps=None, class_even=False):
    return {
        "practice_takers": 30, "bar": 0.5, "gap_target": 0.6,
        "topics": topics, "gaps": gaps or [], "class_even": class_even,
    }


def test_digest_reports_completion_average_and_weakest():
    topics = [
        {"label": "NPV", "pct_mastered": 0.3, "avg_mastered": 0.4, "low_evidence": False},
        {"label": "CAPM", "pct_mastered": 0.8, "avg_mastered": 0.85, "low_evidence": False},
    ]
    d = build_deadline_digest("Midterm Check", completed=24, enrolled=30,
                              agg=_agg(topics, gaps=[topics[0]]))
    assert d["completion_rate"] == 0.8
    assert "24 of 30" in d["body"] and "80%" in d["body"]
    assert d["weakest"] == "NPV"
    assert "NPV" in d["body"]
    # class average = mean(0.4, 0.85) ≈ 0.625 → "62%" or "63%"
    assert d["class_average"] is not None
    assert "Midterm Check" in d["subject"] and "24/30" in d["subject"]


def test_digest_low_evidence_topics_excluded_from_average():
    topics = [
        {"label": "NPV", "pct_mastered": 0.3, "avg_mastered": 0.1, "low_evidence": True},
        {"label": "CAPM", "pct_mastered": 0.8, "avg_mastered": 0.8, "low_evidence": False},
    ]
    d = build_deadline_digest("Check", completed=10, enrolled=20, agg=_agg(topics, gaps=[]))
    assert d["class_average"] == 0.8  # NPV's 0.1 excluded (low evidence)


def test_digest_even_class_has_no_weakest():
    topics = [{"label": "A", "pct_mastered": 0.7, "avg_mastered": 0.7, "low_evidence": False}]
    d = build_deadline_digest("Check", completed=5, enrolled=5, agg=_agg(topics, class_even=True))
    assert d["weakest"] is None
    assert "even" in d["body"].lower()


def test_digest_handles_zero_enrolled():
    d = build_deadline_digest("Check", completed=0, enrolled=0, agg=_agg([]))
    assert d["completion_rate"] is None
    assert d["class_average"] is None
    assert "0 of 0" not in d["body"]
    assert "roster not set up" in d["body"]


def test_digest_completed_exceeds_roster_shows_count_not_broken_ratio():
    # The live demo case: 26 completions, roster count 0 → never "26 of 0 (0%)".
    topics = [{"label": "Bond Valuation", "pct_mastered": 0.27, "avg_mastered": 0.36, "low_evidence": False}]
    d = build_deadline_digest("FinanceBasicConcepts", completed=26, enrolled=0,
                              agg=_agg(topics, gaps=[topics[0]]))
    assert d["completion_rate"] is None
    assert "of 0" not in d["body"] and "0%" not in d["body"]
    assert "26 students completed" in d["body"]
    assert "26/0" not in d["subject"]
    # A real-but-smaller roster: report the count plus the roster size, no bad %.
    d2 = build_deadline_digest("FinanceBasicConcepts", completed=26, enrolled=20, agg=_agg(topics))
    assert d2["completion_rate"] is None
    assert "26 students completed (20 on the roster)" in d2["body"]


def test_digest_falls_back_to_lowest_topic_when_no_gaps():
    topics = [
        {"label": "Hi", "pct_mastered": 0.9, "avg_mastered": 0.9, "low_evidence": False},
        {"label": "Lo", "pct_mastered": 0.2, "avg_mastered": 0.3, "low_evidence": False},
    ]
    d = build_deadline_digest("Check", completed=3, enrolled=4, agg=_agg(topics, gaps=[]))
    assert d["weakest"] == "Lo"


# ── idempotency / timing ────────────────────────────────────────────────────
NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)


def test_send_when_past_deadline_and_not_notified():
    assert should_send_deadline_digest(NOW - timedelta(hours=1), NOW, None) is True


def test_no_send_before_deadline():
    assert should_send_deadline_digest(NOW + timedelta(hours=1), NOW, None) is False


def test_no_send_when_already_notified():
    assert should_send_deadline_digest(NOW - timedelta(hours=1), NOW, NOW) is False


def test_no_send_when_no_deadline_set():
    assert should_send_deadline_digest(None, NOW, None) is False


def test_send_exactly_at_deadline():
    assert should_send_deadline_digest(NOW, NOW, None) is True
