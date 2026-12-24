"""Per-type attempt limits: professor-set config.max_attempts, else practice 5,
assignment 1, exam 1."""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app.http_app import effective_max_attempts
except Exception as exc:  # pragma: no cover
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)


@pytest.mark.parametrize("atype,expected", [
    ("practice", 5), ("assignment", 1), ("exam", 1), (None, 1), ("weird", 1),
])
def test_defaults_by_type(atype, expected):
    assert effective_max_attempts(atype, {}) == expected
    assert effective_max_attempts(atype, None) == expected


@pytest.mark.parametrize("atype", ["practice", "assignment", "exam"])
def test_professor_setting_wins(atype):
    assert effective_max_attempts(atype, {"max_attempts": 3}) == 3
    assert effective_max_attempts(atype, {"max_attempts": "2"}) == 2


@pytest.mark.parametrize("bad", [0, -1, None, "x", True])
def test_invalid_setting_falls_back_to_default(bad):
    assert effective_max_attempts("practice", {"max_attempts": bad}) == 5
    assert effective_max_attempts("exam", {"max_attempts": bad}) == 1


# ── latest_session_per_student: roster shows only each student's latest attempt ──
from datetime import datetime as _dt

from backend.app.http_app import latest_session_per_student


def _row(sid, student, status, completed_at=None):
    return (sid, student, status, 0, completed_at, 0.5)


def test_roster_keeps_latest_completed_attempt_only():
    rows = [  # newest-started first, as the endpoint orders them
        _row("s3", "a@x", "completed", _dt(2026, 3, 3)),
        _row("s2", "b@x", "completed", _dt(2026, 3, 2)),
        _row("s1", "a@x", "completed", _dt(2026, 3, 1)),
    ]
    assert [r[0] for r in latest_session_per_student(rows)] == ["s3", "s2"]


def test_abandoned_retake_does_not_hide_submitted_attempt():
    rows = [_row("new", "a@x", "active"), _row("old", "a@x", "completed", _dt(2026, 3, 1))]
    assert [r[0] for r in latest_session_per_student(rows)] == ["old"]


def test_in_progress_only_student_still_listed():
    rows = [_row("s1", "a@x", "active")]
    assert [r[0] for r in latest_session_per_student(rows)] == ["s1"]
