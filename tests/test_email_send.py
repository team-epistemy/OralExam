"""Unit tests for the outbound-email adapter (Sprint 3 send path).

The HTTP POST is integration-only; here we pin the pure payload shape and the
safe-before-provisioning behavior (no key / no from-address → no-op, never raises).
"""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

from backend.app.email_send import build_email_payload, send_email


def test_resend_payload_shape_single_recipient():
    p = build_email_payload("resend", "exams@epistemy.ai", "stu@x.edu", "Due soon", "Body here")
    assert p == {"from": "exams@epistemy.ai", "to": ["stu@x.edu"],
                 "subject": "Due soon", "text": "Body here"}


def test_payload_accepts_multiple_recipients():
    p = build_email_payload("resend", "exams@epistemy.ai", ["a@x.edu", "b@x.edu"], "s", "b")
    assert p["to"] == ["a@x.edu", "b@x.edu"]


class _S:
    region = "us-west-2"
    email_provider = "resend"
    email_from = ""              # not configured
    email_secret_name = ""       # no secret → resolver returns None


def test_send_is_noop_when_unconfigured(monkeypatch):
    monkeypatch.delenv("EMAIL_API_KEY", raising=False)
    out = send_email(_S(), "stu@x.edu", "subject", "body")
    assert out == {"status": "unconfigured"}       # safe no-op, no exception


def test_send_noop_when_key_present_but_no_from(monkeypatch):
    monkeypatch.setenv("EMAIL_API_KEY", "re_test_dummy")   # key present…
    out = send_email(_S(), "stu@x.edu", "subject", "body")  # …but from_addr empty
    assert out == {"status": "unconfigured"}
