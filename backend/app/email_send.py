"""Outbound email adapter (Sprint 3 send path).

A provider-API adapter so the same code sends from AWS ECS and GCP Cloud Run
(chosen over SES per docs/deadline-scheduler-design.md). The default provider is
Resend (a single JSON POST); the payload builder is pure and unit-tested, while the
actual HTTP call resolves the key from env/Secrets Manager and degrades to a no-op
"unconfigured" result until the key + from-address are provisioned — so the
scheduler tick is safe to run (and test) before Phase C.
"""
from __future__ import annotations

import json as _json
import logging
import os
import urllib.request
import urllib.error

logger = logging.getLogger(__name__)

_PROVIDER_ENDPOINTS = {"resend": "https://api.resend.com/emails"}


def build_email_payload(provider: str, from_addr: str, to, subject: str, body: str) -> dict:
    """Pure provider-shaped JSON body. ``to`` may be a string or list of addresses."""
    recipients = [to] if isinstance(to, str) else list(to)
    if provider == "resend":
        return {"from": from_addr, "to": recipients, "subject": subject, "text": body}
    # Fallback shape (SendGrid-ish / generic); callers on another provider override.
    return {"from": from_addr, "to": recipients, "subject": subject, "text": body}


def _resolve_key(settings) -> str | None:
    """EMAIL_API_KEY env (dev) else Secrets Manager (AWS). Cached per process."""
    key = os.getenv("EMAIL_API_KEY")
    if key:
        return key
    secret = getattr(settings, "email_secret_name", "")
    if not secret:
        return None
    try:
        import boto3
        sm = boto3.client("secretsmanager", region_name=settings.region)
        return sm.get_secret_value(SecretId=secret)["SecretString"].strip()
    except Exception as exc:  # noqa: BLE001 — unprovisioned/inaccessible → no-op
        logger.info("email key unavailable (send disabled): %s", exc)
        return None


def send_email(settings, to, subject: str, body: str, timeout: float = 15.0) -> dict:
    """Send one email via the configured provider. Best-effort and safe to call
    before provisioning: returns ``{"status": "unconfigured"}`` (no exception) when
    the key or from-address is missing, ``{"status": "sent"}`` on success, or
    ``{"status": "error", ...}`` on a provider failure. Never raises to the caller."""
    provider = getattr(settings, "email_provider", "resend")
    from_addr = getattr(settings, "email_from", "") or ""
    key = _resolve_key(settings)
    if not key or not from_addr:
        return {"status": "unconfigured"}
    endpoint = _PROVIDER_ENDPOINTS.get(provider, _PROVIDER_ENDPOINTS["resend"])
    payload = build_email_payload(provider, from_addr, to, subject, body)
    req = urllib.request.Request(
        endpoint, data=_json.dumps(payload).encode(), method="POST",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return {"status": "sent", "code": resp.status}
    except urllib.error.HTTPError as e:
        logger.warning("email send failed (%s): %s", e.code, e.reason)
        return {"status": "error", "code": e.code}
    except Exception as exc:  # noqa: BLE001
        logger.warning("email send failed: %s", exc)
        return {"status": "error", "message": str(exc)[:200]}
