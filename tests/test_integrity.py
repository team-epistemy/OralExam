"""Unit tests for integrity-event wiring (S-C-4.1 / S-C-4.2).

The counter increment + destination storage are raw-SQL (integration-tested against
a DB); here we pin the pure request-model contract and the accepted event set.
"""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app.http_app import IntegrityEventRequest, _INTEGRITY_EVENTS
except Exception as exc:  # pragma: no cover
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)

from pydantic import ValidationError


def test_navigate_away_is_an_accepted_event():
    assert "navigate_away" in _INTEGRITY_EVENTS
    # the originals still accepted
    for e in ("tab_hidden", "window_blur", "paste", "copy", "context_menu", "fullscreen_exit"):
        assert e in _INTEGRITY_EVENTS


def test_detail_is_optional():
    r = IntegrityEventRequest(event="tab_hidden")
    assert r.detail is None


def test_detail_carries_destination():
    r = IntegrityEventRequest(event="navigate_away", detail="https://example.com/x")
    assert r.event == "navigate_away"
    assert r.detail == "https://example.com/x"


def test_detail_length_is_bounded():
    with pytest.raises(ValidationError):
        IntegrityEventRequest(event="navigate_away", detail="x" * 513)
