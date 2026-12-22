"""Unit tests for backend-signed student session tokens (S-E-1.1, Option B)."""
import pytest

from backend.app.session_token import (
    mint, verify, looks_like_session_token, SessionTokenError, PREFIX,
)

SECRET = "test-join-secret"
NOW = 1_000_000


def _tok(ttl=3600, email="stu@x.edu", org="org-1", course="c1", secret=SECRET, at=NOW):
    return mint(email, org, course, secret, at, ttl)


def test_mint_verify_roundtrip_carries_identity():
    p = verify(_tok(), SECRET, NOW + 10)
    assert p["email"] == "stu@x.edu"
    assert p["org_id"] == "org-1"
    assert p["course_id"] == "c1"
    assert p["role"] == "student"      # never anything else


def test_prefix_is_recognizable():
    assert looks_like_session_token(_tok())
    assert _tok().startswith(PREFIX)
    assert not looks_like_session_token("eyJhbGci.cognito.jwt")


def test_expired_token_rejected():
    with pytest.raises(SessionTokenError):
        verify(_tok(ttl=100), SECRET, NOW + 101)


def test_exp_boundary_is_exclusive():
    # now == exp counts as expired; one second earlier is still valid.
    t = _tok(ttl=100)
    assert verify(t, SECRET, NOW + 99)["email"] == "stu@x.edu"
    with pytest.raises(SessionTokenError):
        verify(t, SECRET, NOW + 100)


def test_tampered_payload_rejected():
    t = _tok()
    head, payload, sig = t.split(".", 2)
    bad = f"{head}.{payload}x.{sig}"
    with pytest.raises(SessionTokenError):
        verify(bad, SECRET, NOW)


def test_wrong_secret_rejected():
    with pytest.raises(SessionTokenError):
        verify(_tok(), "other-secret", NOW)


def test_non_session_token_rejected():
    with pytest.raises(SessionTokenError):
        verify("not-a-js-token", SECRET, NOW)


def test_mint_requires_secret():
    with pytest.raises(ValueError):
        mint("a@x.edu", "org", "c", "", NOW, 3600)


def test_role_cannot_be_forged_via_mint():
    # mint takes no role argument — it is always 'student'.
    assert verify(_tok(), SECRET, NOW)["role"] == "student"
