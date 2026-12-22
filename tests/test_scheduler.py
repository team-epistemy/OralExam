"""Unit tests for the deadline-scheduler planner (P-P-4.2 / S-C-3.2 / S-C-3.3).

The planner is the pure decision core; the trigger, email send, and DB writes are
infra (see docs/deadline-scheduler-design.md). These pin the "exactly once" logic.
"""
from datetime import datetime, timedelta, timezone

from backend.app.scheduler import plan_deadline_actions, DEFAULT_REMINDER_OFFSETS

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def _asg(id, deadline, notified=None, recipients=("a@x.edu", "b@x.edu")):
    return {"id": id, "deadline_at": deadline, "notified_at": notified, "recipients": list(recipients)}


# ── digests (instructor, once per assignment) ───────────────────────────────
def test_digest_when_deadline_passed_and_not_notified():
    a = _asg("a1", NOW - timedelta(minutes=5))
    out = plan_deadline_actions(NOW, [a], [], set())
    assert out["digests"] == ["a1"]


def test_no_digest_before_deadline_or_once_notified():
    future = _asg("a1", NOW + timedelta(hours=1))
    already = _asg("a2", NOW - timedelta(hours=1), notified=NOW - timedelta(minutes=1))
    out = plan_deadline_actions(NOW, [future, already], [], set())
    assert out["digests"] == []


def test_no_deadline_is_skipped():
    out = plan_deadline_actions(NOW, [_asg("a1", None)], [], set())
    assert out == {"digests": [], "auto_submits": [], "reminders": []}


# ── auto-submit (S-C-3.2) ───────────────────────────────────────────────────
def test_active_sessions_autosubmit_only_for_passed_deadlines():
    passed = _asg("a1", NOW - timedelta(minutes=1))
    future = _asg("a2", NOW + timedelta(hours=3))
    sessions = [
        {"assignment_id": "a1", "session_id": "s1"},
        {"assignment_id": "a2", "session_id": "s2"},
        {"assignment_id": "a1", "session_id": "s3"},
    ]
    out = plan_deadline_actions(NOW, [passed, future], sessions, set())
    assert sorted(out["auto_submits"]) == ["s1", "s3"]   # a2's open session is untouched


# ── reminders (S-C-3.3 + P-P-4.3, 48h + 24h + 2h, per recipient, once each) ──
def test_reminder_fires_after_crossing_the_lead_threshold():
    # Deadline in 90 min → the 2h window is open, the 24h and 48h windows long open.
    a = _asg("a1", NOW + timedelta(minutes=90), recipients=["a@x.edu"])
    out = plan_deadline_actions(NOW, [a], [], set())
    keys = {(r["recipient"], r["offset_key"]) for r in out["reminders"]}
    assert keys == {("a@x.edu", "48h"), ("a@x.edu", "24h"), ("a@x.edu", "2h")}


def test_48h_reminder_fires_before_the_24h_window_opens():
    # Deadline in 30h → the 48h window is open but 24h/2h are not yet (P-P-4.3).
    a = _asg("a1", NOW + timedelta(hours=30), recipients=["a@x.edu"])
    out = plan_deadline_actions(NOW, [a], [], set())
    keys = {(r["recipient"], r["offset_key"]) for r in out["reminders"]}
    assert keys == {("a@x.edu", "48h")}


def test_reminder_not_due_before_any_lead_window():
    a = _asg("a1", NOW + timedelta(hours=49), recipients=["a@x.edu"])  # >48h out
    out = plan_deadline_actions(NOW, [a], [], set())
    assert out["reminders"] == []


def test_reminder_is_not_resent_once_in_the_ledger():
    a = _asg("a1", NOW + timedelta(minutes=90), recipients=["a@x.edu"])
    sent = {("a1", "a@x.edu", "48h"), ("a1", "a@x.edu", "24h")}  # earlier leads sent
    out = plan_deadline_actions(NOW, [a], [], sent)
    keys = {(r["recipient"], r["offset_key"]) for r in out["reminders"]}
    assert keys == {("a@x.edu", "2h")}       # only the 2h reminder remains


def test_no_reminders_after_deadline_passed():
    a = _asg("a1", NOW - timedelta(minutes=1), recipients=["a@x.edu"])
    out = plan_deadline_actions(NOW, [a], [], set())
    assert out["reminders"] == []            # past deadline → digest path, not reminders


def test_reminders_cover_every_recipient():
    a = _asg("a1", NOW + timedelta(minutes=30), recipients=["a@x.edu", "b@x.edu", "c@x.edu"])
    out = plan_deadline_actions(NOW, [a], [], set())
    recips = {r["recipient"] for r in out["reminders"]}
    assert recips == {"a@x.edu", "b@x.edu", "c@x.edu"}


def test_default_offsets_are_48h_24h_and_2h():
    assert set(DEFAULT_REMINDER_OFFSETS) == {"48h", "24h", "2h"}
