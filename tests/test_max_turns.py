"""Turns per question: professor-set config.max_turns (1..20), else 5, enforced
server-side in submit_answer."""
import inspect
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app import http_app
    from backend.app.http_app import (
        DEFAULT_MAX_TURNS, MAX_TURNS_LIMIT, AssignmentSettingsRequest,
        count_counted_answers, effective_max_turns,
    )
except Exception as exc:  # pragma: no cover
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)

from pydantic import ValidationError


def test_default_is_five():
    assert DEFAULT_MAX_TURNS == 5
    assert effective_max_turns({}) == 5
    assert effective_max_turns(None) == 5


def test_professor_setting_wins():
    assert effective_max_turns({"max_turns": 3}) == 3
    assert effective_max_turns({"max_turns": "8"}) == 8


def test_setting_is_capped():
    assert effective_max_turns({"max_turns": 999}) == MAX_TURNS_LIMIT


@pytest.mark.parametrize("bad", [0, -2, None, "x", True])
def test_invalid_setting_falls_back(bad):
    assert effective_max_turns({"max_turns": bad}) == 5


def test_settings_request_bounds():
    assert AssignmentSettingsRequest(max_turns=1).max_turns == 1
    assert AssignmentSettingsRequest(max_turns=20).max_turns == 20
    for bad in (0, 21):
        with pytest.raises(ValidationError):
            AssignmentSettingsRequest(max_turns=bad)


def test_explicit_null_is_distinguishable_from_omitted():
    assert "max_turns" in AssignmentSettingsRequest(max_turns=None).model_fields_set
    assert "max_turns" not in AssignmentSettingsRequest().model_fields_set


def test_clarifying_questions_and_blanks_do_not_count():
    answers = [
        "Interest compounds over time so money today is worth more.",
        "Can you rephrase the question?",
        "",
        None,
        "Because of opportunity cost.",
    ]
    assert count_counted_answers(answers) == 2


def test_submit_answer_enforces_cap_before_grading():
    src = inspect.getsource(http_app)
    start = src.index("def submit_answer(")
    body = src[start:src.index("@app.post(R.SESSION_ANSWER_AUDIO_URL)")]
    cap = body.index("answers_given >= max_turns")
    # Checked before the turn is recorded and before any grading work. (The question's
    # expected_path is read before the cap now — it sizes the per-question turn budget —
    # but that is a cheap read, not grading, and the cap still precedes the LLM eval.)
    assert cap < body.index("INSERT INTO session_turn")
    assert cap < body.index("EDS Formula Path")
    assert "NOT COALESCE(replaced, false)" in body[:cap]
    assert '"turn_cap_reached": True' in body
    # The cap is now a per-question budget, not the flat assignment max.
    assert "max_turns = turn_budget(" in body


# ── Demo links default to 45 days / 50 attempts ──
def test_demo_link_defaults():
    from backend.app.http_app import DemoLinkCreateRequest, DemoLinkOptionsRequest
    for req in (DemoLinkCreateRequest(assignment_id="a"), DemoLinkOptionsRequest()):
        assert req.days == 45
        assert req.max_attempts == 50
