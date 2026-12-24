"""Unit tests for the assignment-settings request model (P-S-4.1).

The update itself is raw-SQL (integration-tested); here we pin the request contract
that guards the endpoint — including the omitted-vs-cleared distinction the handler
relies on to decide whether to touch deadline_at.
"""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app.http_app import AssignmentSettingsRequest
except Exception as exc:  # pragma: no cover
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)

from pydantic import ValidationError


def test_all_fields_optional():
    r = AssignmentSettingsRequest()
    assert r.deadline_at is None and r.time_limit_minutes is None and r.max_attempts is None
    assert r.model_fields_set == set()          # nothing provided → handler leaves all as-is


def test_omitted_vs_cleared_deadline_is_distinguishable():
    cleared = AssignmentSettingsRequest(deadline_at=None)
    assert "deadline_at" in cleared.model_fields_set   # explicitly set → handler clears it
    omitted = AssignmentSettingsRequest(time_limit_minutes=30)
    assert "deadline_at" not in omitted.model_fields_set  # untouched


def test_full_settings():
    r = AssignmentSettingsRequest(deadline_at="2026-12-31T23:59:00Z",
                                  time_limit_minutes=45, max_attempts=2)
    assert r.deadline_at == "2026-12-31T23:59:00Z"
    assert r.time_limit_minutes == 45 and r.max_attempts == 2


def test_bounds_enforced():
    with pytest.raises(ValidationError):
        AssignmentSettingsRequest(time_limit_minutes=0)       # ge=1
    with pytest.raises(ValidationError):
        AssignmentSettingsRequest(max_attempts=0)             # ge=1


def test_max_attempts_null_is_distinguishable_from_omitted():
    assert "max_attempts" in AssignmentSettingsRequest(max_attempts=None).model_fields_set
    assert "max_attempts" not in AssignmentSettingsRequest().model_fields_set
