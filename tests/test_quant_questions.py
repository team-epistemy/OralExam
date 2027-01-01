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

import pytest

os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")
os.environ.setdefault("AWS_REGION", "us-west-2")

# CI installs only the lean requirements.txt (no fastapi). http_app imports fastapi at
# module load, so skip this whole module there — matching the other http_app tests.
pytest.importorskip("fastapi")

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


# ── Dynamic turn budget (P-Q-2): turn_budget() ───────────────────────────────

def _path(n_nodes, n_edges):
    return {
        "nodes": [{"label": f"c{i}"} for i in range(n_nodes)],
        "edges": [{"src": "a", "dst": "b"} for _ in range(n_edges)],
    }


def test_budget_unauthored_path_falls_back_to_assignment_max():
    # No nodes yet (path not filled) → never under-probe; use the assignment max.
    assert H.turn_budget({}, "balanced", 5) == 5
    assert H.turn_budget({"nodes": [], "edges": []}, "balanced", 5) == 5
    assert H.turn_budget(None, "balanced", 4) == 4  # non-dict → treated as unauthored


def test_budget_focused_question_gets_one_turn():
    # Real focused question: has a concept but no causal links → ask once, no follow-up.
    assert H.turn_budget(_path(1, 0), "recall", 5) == 1
    assert H.turn_budget(_path(2, 0), "balanced", 5) == 1


def test_budget_scales_with_edges():
    assert H.turn_budget(_path(3, 1), "balanced", 5) == 2
    assert H.turn_budget(_path(4, 2), "balanced", 5) == 3
    assert H.turn_budget(_path(5, 3), "balanced", 5) == 4


def test_budget_deep_adds_one():
    assert H.turn_budget(_path(3, 1), "deep", 5) == 3   # 1 + 1 edge + 1 deep
    assert H.turn_budget(_path(2, 0), "deep", 5) == 2   # focused but deep → 2


def test_budget_clamps_to_assignment_max():
    # Many links, but the professor's max is the outer cap.
    assert H.turn_budget(_path(9, 8), "deep", 5) == 5
    assert H.turn_budget(_path(6, 4), "deep", 5) == 5   # 1+4+1 = 6 → capped at 5


def test_budget_floor_and_bad_max():
    assert H.turn_budget(_path(1, 0), "balanced", 0) == 1      # cap floored to >=1
    assert H.turn_budget(_path(3, 1), "balanced", "oops") == 2  # bad max → DEFAULT cap (5)


# ── Bank generator honors modality (reachable via build/regenerate) ──────────

def _bank_prompt(modality, monkeypatch):
    seen = _capture_prompts(monkeypatch)
    H._generate_concept_banks(
        None, [{"label": "Present value", "definition": "worth today"}],
        [], "balanced", modality=modality,
    )
    return seen


def test_concept_banks_conceptual_prompt_unchanged(monkeypatch):
    seen = _bank_prompt("conceptual", monkeypatch)
    assert "Favor conceptual understanding over low-level arithmetic" in seen["system"]
    assert "SET UP the calculation" not in seen["system"]


def test_concept_banks_quantitative_is_explain_the_setup(monkeypatch):
    seen = _bank_prompt("quantitative", monkeypatch)
    sys = seen["system"]
    assert "QUANTITATIVE" in sys
    assert "SET UP the calculation" in sys
    assert "no final number is required" in sys
    assert "NEVER ask the student to 'compute'" in sys


# ── Expected-path fill honors modality (so quant scores on the setup) ────────

def _path_prompt(modality, monkeypatch):
    seen = _capture_prompts(monkeypatch)
    # call_bedrock is stubbed to return a reply dict; _generate_expected_path returns it.
    H._generate_expected_path(None, "Set up the PV of a loan.", ["Present value"], modality=modality)
    return seen


def test_expected_path_conceptual_prompt_unchanged(monkeypatch):
    seen = _path_prompt("conceptual", monkeypatch)
    assert "expected reasoning path" in seen["system"]
    assert "quantities/concepts" not in seen["system"]


def test_expected_path_quantitative_captures_the_setup(monkeypatch):
    seen = _path_prompt("quantitative", monkeypatch)
    sys = seen["system"]
    assert "expected SETUP" in sys
    assert "quantities/concepts to name and explain" in sys
    assert "NOT the arithmetic" in sys


# ── Build / Assign request models carry modality ─────────────────────────────

def test_build_and_assign_requests_default_conceptual():
    assert H.BuildExamRequest().modality == "conceptual"
    aq = [H.ExamAssignQuestion(q="Set up the PV.")]
    assert H.AssignExamRequest(title="t", questions=aq).modality == "conceptual"
    assert H.UpdateAssignmentRequest(title="t", questions=aq).modality == "conceptual"


def test_build_request_accepts_quantitative():
    assert H.BuildExamRequest(modality="quantitative").modality == "quantitative"


# ── Hint ladder penalty (P-Q): apply_hint_penalty ────────────────────────────

def test_hint_penalty_none_and_scaling():
    from backend.constants import apply_hint_penalty, HINT_EDS_PENALTY, MAX_HINT_RUNGS
    assert apply_hint_penalty(0.8, 0) == 0.8              # no hints → unchanged
    assert apply_hint_penalty(0.8, 1) == round(0.8 - HINT_EDS_PENALTY, 4)
    assert apply_hint_penalty(0.8, 2) == round(0.8 - 2 * HINT_EDS_PENALTY, 4)
    # Capped at MAX_HINT_RUNGS — a 3rd hint costs nothing extra.
    assert apply_hint_penalty(0.8, 5) == round(0.8 - MAX_HINT_RUNGS * HINT_EDS_PENALTY, 4)


def test_hint_penalty_floors_at_zero_and_tolerates_bad_input():
    from backend.constants import apply_hint_penalty
    assert apply_hint_penalty(0.03, 1) == 0.0            # never below 0
    assert apply_hint_penalty(0.8, None) == 0.8          # bad count → no penalty
    assert apply_hint_penalty(0.8, -2) == 0.8


def test_raw_is_hint_parses_flag():
    assert H._raw_is_hint({"hint": True}) is True
    assert H._raw_is_hint({"answered": False}) is False
    assert H._raw_is_hint('{"hint": true}') is True
    assert H._raw_is_hint(None) is False


# ── Professor knob: hint-ladder tuning (per-assignment config) ────────────────

def test_hint_config_defaults_and_overrides():
    from backend.constants import HINT_EDS_PENALTY, MAX_HINT_RUNGS
    assert H._hint_config({}) == (HINT_EDS_PENALTY, MAX_HINT_RUNGS)
    assert H._hint_config(None) == (HINT_EDS_PENALTY, MAX_HINT_RUNGS)
    assert H._hint_config({"hint_penalty": 0.1, "max_hint_rungs": 3}) == (0.1, 3)
    # Bad values fall back to the defaults.
    assert H._hint_config({"hint_penalty": "x", "max_hint_rungs": "y"}) == (HINT_EDS_PENALTY, MAX_HINT_RUNGS)


def test_apply_hint_penalty_respects_overrides():
    from backend.constants import apply_hint_penalty
    assert apply_hint_penalty(0.8, 1, per_rung=0.1, max_rungs=2) == 0.70
    assert apply_hint_penalty(0.8, 5, per_rung=0.1, max_rungs=2) == 0.60   # capped at 2


def test_settings_request_accepts_hint_tuning():
    req = H.AssignmentSettingsRequest(hint_penalty=0.1, max_hint_rungs=3)
    assert req.hint_penalty == 0.1 and req.max_hint_rungs == 3
    assert H.AssignmentSettingsRequest().hint_penalty is None  # omitted = unchanged


# ── Professor knob: quant proportion (mixed assignments) ─────────────────────

def test_quant_proportion_explicit_and_derived():
    assert H._quant_proportion(H.BuildExamRequest(quant_proportion=0.4)) == 0.4
    assert H._quant_proportion(H.BuildExamRequest(modality="quantitative")) == 1.0  # derived
    assert H._quant_proportion(H.BuildExamRequest()) == 0.0                         # conceptual default
    # Explicit 0 on a quant toggle still means all-conceptual generation.
    assert H._quant_proportion(H.BuildExamRequest(modality="quantitative", quant_proportion=0.0)) == 0.0


def _concepts(*ids):
    return [{"id": i, "label": i.upper()} for i in ids]


def test_split_quant_concepts():
    quant, conceptual, ids = H._split_quant_concepts(_concepts("a", "b", "c", "d"), 0.5)
    assert [c["id"] for c in quant] == ["a", "b"]
    assert [c["id"] for c in conceptual] == ["c", "d"]
    assert ids == {"a", "b"}
    # Extremes.
    assert H._split_quant_concepts(_concepts("a", "b"), 0.0)[2] == set()
    q1, c1, ids1 = H._split_quant_concepts(_concepts("a", "b"), 1.0)
    assert [c["id"] for c in q1] == ["a", "b"] and c1 == [] and ids1 == {"a", "b"}
    # Falls back to label when a concept has no id.
    _, _, ids2 = H._split_quant_concepts([{"label": "X"}], 1.0)
    assert ids2 == {"X"}


def test_difficulty_json_carries_modality():
    import json as _json
    q = _json.loads(H._difficulty_json("balanced", "quantitative"))
    assert q["modality"] == "quantitative" and q["sub_mode"] == "explain_setup" and q["level"] == "balanced"
    c = _json.loads(H._difficulty_json("deep", "conceptual"))
    assert c["modality"] == "conceptual" and "sub_mode" not in c
    bad = _json.loads(H._difficulty_json("recall", "nonsense"))
    assert bad["modality"] == "conceptual"  # unknown → conceptual


def test_assign_question_carries_optional_modality():
    assert H.ExamAssignQuestion(q="Set up the PV.").modality is None
    assert H.ExamAssignQuestion(q="Set up the PV.", modality="quantitative").modality == "quantitative"
    assert H.BuildExamRequest().quant_proportion is None


# ── Execution model (slice 1): safe_eval_arithmetic ──────────────────────────

def test_safe_eval_basic_and_variables():
    from backend.constants import safe_eval_arithmetic as ev
    assert ev("2 + 3 * 4") == 14.0
    assert ev("PMT * n", {"PMT": 300, "n": 48}) == 14400.0
    assert ev("(1 + r)**2", {"r": 0.1}) == pytest.approx(1.21)
    assert ev("(1 + r)^2", {"r": 0.1}) == pytest.approx(1.21)   # ^ normalised to **
    assert ev("sqrt(16)") == 4.0


def test_safe_eval_annuity_formula():
    from backend.constants import safe_eval_arithmetic as ev
    v = ev("PMT * (1 - (1 + r)**-n) / r", {"PMT": 300, "r": 0.005, "n": 48})
    assert 12700 < v < 12850   # ≈ 12774


def test_safe_eval_rejects_unsafe_and_unknown():
    from backend.constants import safe_eval_arithmetic as ev
    import pytest as _pt  # noqa
    assert ev("__import__('os').system('x')") is None
    assert ev("x + 1", {}) is None              # unknown name
    assert ev("foo(2)") is None                 # non-whitelisted call
    assert ev("") is None and ev(None) is None
    assert ev("1 / 0") is None                  # math error → None
    assert ev("True + 1", {}) is None           # bool literal rejected


# ── Execution model (slice 1): _verify_execution ─────────────────────────────

def test_verify_execution_recomputes_and_discards_llm_value():
    path = {"nodes": [], "edges": [],
            "execution": {"formula": "PMT * n", "inputs": {"PMT": 300, "n": 48},
                          "value": 999999, "unit": "USD", "rel_tol": 0.02}}
    out = H._verify_execution(path)
    assert out["execution"]["value"] == 14400.0    # recomputed, LLM's 999999 discarded
    assert out["execution"]["formula"] == "PMT * n"
    assert out["execution"]["unit"] == "USD"
    assert out["execution"]["rel_tol"] == 0.02


def test_verify_execution_drops_unverifiable_block():
    bad = {"nodes": [{"label": "x"}], "edges": [],
           "execution": {"formula": "PMT * unknown", "inputs": {"PMT": 300}}}
    out = H._verify_execution(bad)
    assert "execution" not in out          # unverifiable → dropped
    assert out["nodes"] == [{"label": "x"}]  # rest preserved


def test_verify_execution_noop_and_tolerance_defaults():
    # No execution block → unchanged.
    assert H._verify_execution({"nodes": [], "edges": []}) == {"nodes": [], "edges": []}
    # Missing rel_tol defaults to 0.01; an absurd rel_tol is clamped to 0.5.
    d = H._verify_execution({"execution": {"formula": "2*2", "inputs": {}}})
    assert d["execution"]["value"] == 4.0 and d["execution"]["rel_tol"] == 0.01
    c = H._verify_execution({"execution": {"formula": "2*2", "rel_tol": 5}})
    assert c["execution"]["rel_tol"] == 0.5


# ── Execution model (slice 2): final-answer capture + execution_weight knob ──

def test_submit_answer_request_accepts_final_answer():
    r = H.SubmitAnswerRequest(question_index=0, answer_text="PV = 1000/1.1^2", final_answer="826.45")
    assert r.final_answer == "826.45"
    assert H.SubmitAnswerRequest(question_index=0, answer_text="x").final_answer is None


def test_settings_request_accepts_execution_weight():
    assert H.AssignmentSettingsRequest(execution_weight=0.1).execution_weight == 0.1
    assert H.AssignmentSettingsRequest().execution_weight is None  # omitted = unchanged
    # Out of range rejected (cap is 0.10).
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        H.AssignmentSettingsRequest(execution_weight=0.5)


# ── Execution model (slice 3): blend_execution + _execution_score ────────────

def test_blend_execution_inert_at_zero():
    from backend.constants import blend_execution
    assert blend_execution(0.8, 1.0, 0.0) == 0.8      # default weight → unchanged
    assert blend_execution(0.8, 0.0, 0.0) == 0.8
    assert blend_execution(0.8, 1.0, None) == 0.8     # bad weight → unchanged


def test_blend_execution_mixes_and_clamps():
    from backend.constants import blend_execution
    assert blend_execution(0.5, 1.0, 0.10) == 0.55    # 0.9*0.5 + 0.1*1.0
    assert blend_execution(0.8, 0.0, 0.10) == 0.72    # 0.9*0.8 + 0
    # weight above the cap is clamped to 0.10.
    assert blend_execution(0.5, 1.0, 0.9) == 0.55


def test_parse_final_answer_lenient():
    assert H._parse_final_answer("$12,775.46") == pytest.approx(12775.46)
    assert H._parse_final_answer(" 19.56% ") == pytest.approx(19.56)
    assert H._parse_final_answer("1.2e3") == 1200.0
    assert H._parse_final_answer("not a number") is None
    assert H._parse_final_answer("") is None and H._parse_final_answer(None) is None


def _exec_path(value, rel_tol=0.01):
    return {"execution": {"formula": "x", "value": value, "rel_tol": rel_tol}}


def test_execution_score_within_tolerance():
    assert H._execution_score(_exec_path(12775.46), "12775") == 1.0      # within 1%
    assert H._execution_score(_exec_path(12775.46), "12000") == 0.0      # outside 1%
    assert H._execution_score(_exec_path(100.0, rel_tol=0.05), "103") == 1.0  # within 5%


def test_execution_score_missing_answer_is_zero_and_noop_without_block():
    # Weighted but no typed number → 0 (the student was asked).
    assert H._execution_score(_exec_path(826.0), None) == 0.0
    assert H._execution_score(_exec_path(826.0), "") == 0.0
    # No execution block (conceptual, or unverifiable quant) → not applicable.
    assert H._execution_score({"nodes": []}, "826") is None
    assert H._execution_score({}, "826") is None
