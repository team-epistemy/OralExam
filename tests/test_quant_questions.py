"""Quantitative question modality (P-Q-1).

`_build_question_dicts` gains a `modality`:
  - "conceptual" (default) — the existing causal-mechanism prompt, unchanged.
  - "quantitative" — an explain-the-setup prompt (set up the calculation, explain each
    term, NEVER compute a number) whose expected_path captures setup quantities (nodes)
    and the relationships between them (edges).

These tests stub the Bedrock call and inspect the prompts the generator sends and the
dicts it returns. Scoring is intentionally untouched (EDS = 0.4·node + 0.6·edge already
ignores arithmetic), so there is nothing modality-specific to test there.
"""
from __future__ import annotations

import os

os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")
os.environ.setdefault("AWS_REGION", "us-west-2")

from backend.app import http_app as H  # noqa: E402


# A valid-looking generator payload so parsing produces one question dict.
_FAKE_LLM_REPLY = {
    "questions": [{
        "topic": "Present value",
        "question": "Set up the present value of a $300/month, 48-month loan at 0.5%/mo.",
        "difficulty": "balanced",
        "concept_ids": ["Present value", "Annuity"],
        "expected_path": {
            "nodes": [{"label": "Present value", "definition": "worth today"}],
            "edges": [], "extensions": [],
        },
    }]
}


def _capture_prompts(monkeypatch):
    """Stub H.call_bedrock; return a dict that fills with the prompts it was sent."""
    seen: dict = {}

    def fake_call_bedrock(settings, system_prompt, user_prompt, **kwargs):
        seen["system"] = system_prompt
        seen["user"] = user_prompt
        return _FAKE_LLM_REPLY

    monkeypatch.setattr(H, "call_bedrock", fake_call_bedrock)
    return seen


def _build(modality, monkeypatch):
    seen = _capture_prompts(monkeypatch)
    out = H._build_question_dicts(
        None, concepts=[{"label": "Present value", "definition": "worth today"}],
        chunks=["Discounting moves future cash to the present."],
        difficulty="balanced", domain="finance", count=1, modality=modality,
    )
    return seen, out


# ── Defaults & plumbing ──────────────────────────────────────────────────────

def test_request_defaults_to_conceptual():
    req = H.GenerateQuestionsRequest()
    assert req.modality == "conceptual"


def test_request_accepts_quantitative():
    req = H.GenerateQuestionsRequest(modality="quantitative")
    assert req.modality == "quantitative"


def test_request_rejects_unknown_modality():
    import pytest
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        H.GenerateQuestionsRequest(modality="multiple_choice")


def test_modality_flows_into_output_dicts(monkeypatch):
    _, out = _build("quantitative", monkeypatch)
    assert out and out[0]["modality"] == "quantitative"
    _, out2 = _build("conceptual", monkeypatch)
    assert out2[0]["modality"] == "conceptual"


# ── Conceptual prompt is unchanged (regression) ──────────────────────────────

def test_conceptual_prompt_is_the_mechanism_prompt(monkeypatch):
    seen, _ = _build("conceptual", monkeypatch)
    assert "causal mechanisms" in seen["system"]
    assert "parrot definitions" in seen["system"]
    # Must NOT leak the quantitative framing into the default path.
    assert "no final number is required" not in seen["system"]
    assert "SET UP the calculation" not in seen["system"]


# ── Quantitative prompt: explain-the-setup, never compute ─────────────────────

def test_quant_system_prompt_is_explain_the_setup(monkeypatch):
    seen, _ = _build("quantitative", monkeypatch)
    sys = seen["system"]
    assert "QUANTITATIVE" in sys
    assert "SET UP the calculation" in sys
    assert "no final number is required" in sys
    # The anti-compute instruction must be present.
    assert "NEVER ask them to 'compute'" in sys


def test_quant_user_prompt_frames_setup_expected_path(monkeypatch):
    seen, _ = _build("quantitative", monkeypatch)
    user = seen["user"]
    assert "quantitative oral exam questions" in user
    assert "no final number is required" in user
    # expected_path reframed: nodes = quantities/concepts, edges = relationships/steps.
    assert "quantities/concepts the setup must NAME and EXPLAIN" in user
    assert "relationships/steps linking the quantities" in user


def test_quant_does_not_ask_the_student_to_compute(monkeypatch):
    seen, _ = _build("quantitative", monkeypatch)
    blob = (seen["system"] + "\n" + seen["user"]).lower()
    # The prompt tells the model never to ask the student to compute/calculate a number;
    # it should instead ask to "set up" and "explain".
    assert "set up" in blob and "explain" in blob
