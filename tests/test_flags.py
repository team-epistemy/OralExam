"""Unit tests for the topic-flag request model (P-P-4.1).

The flag CRUD itself is raw-SQL and integration-tested against a DB; here we cover
the pure request-model validation, which is what guards the endpoint input.
"""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app.http_app import FlagCreateRequest
except Exception as exc:  # pragma: no cover - lean CI without fastapi etc.
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)

from pydantic import ValidationError


def test_flag_request_requires_concept_id():
    with pytest.raises(ValidationError):
        FlagCreateRequest()  # concept_id is mandatory


def test_flag_request_minimal_is_valid():
    r = FlagCreateRequest(concept_id="capm")
    assert r.concept_id == "capm"
    assert r.label is None and r.note is None and r.assignment_id is None


def test_flag_request_full():
    r = FlagCreateRequest(concept_id="npv", label="NPV", note="revisit discounting",
                          assignment_id="11111111-1111-1111-1111-111111111111")
    assert r.label == "NPV" and r.note == "revisit discounting"
    assert r.assignment_id == "11111111-1111-1111-1111-111111111111"
