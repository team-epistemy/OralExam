"""Unit tests for the join-link validation core (S-E-1.1)."""
from datetime import datetime, timedelta, timezone

from backend.app.join_links import evaluate_join_link

NOW = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc)


def test_missing_token_is_not_found():
    assert evaluate_join_link(False, None, NOW) == "not_found"


def test_valid_unexpired_link_is_ok():
    assert evaluate_join_link(True, NOW + timedelta(days=1), NOW) == "ok"


def test_expired_link_is_expired():
    assert evaluate_join_link(True, NOW - timedelta(seconds=1), NOW) == "expired"


def test_no_expiry_is_ok():
    assert evaluate_join_link(True, None, NOW) == "ok"


def test_expiry_exactly_now_is_still_ok():
    # expires_at == now is not yet past, so the link is still usable.
    assert evaluate_join_link(True, NOW, NOW) == "ok"
