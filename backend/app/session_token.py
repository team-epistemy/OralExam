"""Backend-signed student session tokens for credential-free join (S-E-1.1, Option B).

A join link resolves to one of these: a compact, HMAC-signed bearer token that the
auth chokepoint accepts in place of a Cognito access token, yielding a normal
student identity (email + org, role always 'student') so every existing student
endpoint works unchanged. Pure and web-free so sign/verify is unit-tested; time is
passed in (no wall-clock here).

Format: ``js1.<b64url(payload_json)>.<b64url(hmac_sha256)>``. The ``js1.`` prefix lets
the middleware cheaply tell these apart from Cognito JWTs and never send one to the
token validator. The signature covers the payload segment exactly as transmitted.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json

PREFIX = "js1."


class SessionTokenError(Exception):
    """Token is malformed, has a bad signature, or has expired."""


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(seg: str) -> bytes:
    pad = "=" * (-len(seg) % 4)
    return base64.urlsafe_b64decode(seg + pad)


def _sign(payload_seg: str, secret: str) -> str:
    sig = hmac.new(secret.encode("utf-8"), payload_seg.encode("ascii"), hashlib.sha256).digest()
    return _b64e(sig)


def mint(email: str, org_id: str, course_id: str, secret: str,
         issued_at: int, ttl_seconds: int) -> str:
    """Sign a student session token. ``issued_at`` is unix seconds; the token expires
    at ``issued_at + ttl_seconds``. Role is always 'student' — a join link can never
    mint staff access. Raises ValueError if no secret is configured."""
    if not secret:
        raise ValueError("join session secret is not configured")
    payload = {"email": email, "org_id": org_id, "course_id": course_id,
               "role": "student", "exp": int(issued_at) + int(ttl_seconds)}
    payload_seg = _b64e(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    return PREFIX + payload_seg + "." + _sign(payload_seg, secret)


def looks_like_session_token(token: str) -> bool:
    """Cheap check so the middleware can route only our tokens to verify()."""
    return isinstance(token, str) and token.startswith(PREFIX)


def verify(token: str, secret: str, now: int) -> dict:
    """Validate signature + expiry, returning the payload dict. ``now`` is unix
    seconds. Raises SessionTokenError on any problem — never returns a bad payload."""
    if not secret or not looks_like_session_token(token):
        raise SessionTokenError("not a session token")
    try:
        _, payload_seg, sig_seg = token.split(".", 2)
    except ValueError:
        raise SessionTokenError("malformed token")
    expected = _sign(payload_seg, secret)
    if not hmac.compare_digest(expected, sig_seg):   # constant-time
        raise SessionTokenError("bad signature")
    try:
        payload = json.loads(_b64d(payload_seg))
    except Exception:
        raise SessionTokenError("malformed payload")
    if not isinstance(payload, dict) or "exp" not in payload:
        raise SessionTokenError("malformed payload")
    if int(now) >= int(payload["exp"]):
        raise SessionTokenError("expired")
    return payload
