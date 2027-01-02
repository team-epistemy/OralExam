"""Feedback 2 wiring into the results payload: generation, caching, and disclosure.

The disclosure tests are the important ones — a Feedback 2 body names rubric
concepts the student never produced, so it must not reach a student whose grade is
unreleased (they may still have a retake) or whose session is unfinished.
"""
import json

import pytest

pytest.importorskip("fastapi")  # http_app imports fastapi at module load
from backend.app import http_app  # noqa: E402
from backend.app.http_app import _query_exam_results, _withhold_unreleased  # noqa: E402


PATH = {
    "nodes": [{"label": "Financial leverage"}, {"label": "Equity beta"},
              {"label": "Cost of equity"}],
    "edges": [{"src": "Financial leverage", "dst": "Equity risk",
               "explanation": "Debt is a fixed claim ahead of equity."},
              {"src": "Equity risk", "dst": "Equity beta",
               "explanation": "Wider swings raise levered beta."}],
}

BODY = ("You've got both ends - debt raises risk, and risk raises what shareholders "
        "demand. What's missing is the middle: equity beta.")


class _Cursor:
    def __init__(self, rows):
        self._rows = list(rows)
        self.calls = []

    def execute(self, sql, params=None):
        self.calls.append((" ".join(sql.split()), params))

    def fetchone(self):
        return self._rows.pop(0) if self._rows else None

    def fetchall(self):
        return self._rows.pop(0) if self._rows else []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _Repo:
    def __init__(self, rows):
        self.cursor_obj = _Cursor(rows)
        self.conn = self

    def cursor(self):
        return self.cursor_obj

    def commit(self):
        pass

    def rollback(self):
        pass


def _turn(answer="More debt makes it riskier.", nodes=("Financial leverage",),
          edges=(0,)):
    """One session_turn row as _query_exam_results selects it (9 columns)."""
    return ("q1", "Why does cost of equity rise?", answer, 0.5,
            {"feedback": "Thin on mechanism."},
            {"node_score": 0.33, "edge_score": 0.5, "gen_score": 0.0,
             "nodes_detected": list(nodes), "edges_demonstrated": list(edges)},
            ["concept-x"], False, PATH)


def _rows(grade_row, assignment_type, turns=None, status="completed",
          cache=None):
    """Row queue: session, turns, config, grade, practice probes, focus lookup,
    then the Feedback 2 regclass probe and cache read."""
    return [("s1", status, None), turns or [_turn()], ({},), grade_row,
            ("1",), (assignment_type,), None,
            ("session_feedback_v2",), cache]


@pytest.fixture
def stub_llm(monkeypatch):
    """Record calls and return a canned Feedback 2 payload."""
    calls = []

    def _fake(settings, system, user, **kw):
        calls.append({"system": system, "user": user})
        return {"questions": {"q1": BODY}, "overall": "Overall summary."}

    monkeypatch.setattr(http_app, "call_bedrock", _fake)
    return calls


def test_practice_results_carry_both_feedback_variants(stub_llm):
    out = _query_exam_results(_Repo(_rows(None, "practice")), "a1", "stud@x.edu",
                              for_student=True, settings=object(), org_id="org1")
    assert out["feedback_v2"] == "Overall summary."
    assert out["question_results"][0]["feedback_v2"] == BODY
    # Feedback 1 is untouched and still present — the two are shown side by side.
    assert out["question_results"][0]["feedback"] == "Thin on mechanism."


def test_the_model_is_told_what_is_missing_not_asked_to_decide(stub_llm):
    _query_exam_results(_Repo(_rows(None, "practice")), "a1", "stud@x.edu",
                        for_student=True, settings=object(), org_id="org1")
    user = stub_llm[0]["user"]
    assert "Equity beta" in user and "Cost of equity" in user      # the missing nodes
    assert "Wider swings raise levered beta." in user              # the missing edge
    assert "Financial leverage" in user                            # credited already
    assert "Do NOT decide what is missing" in stub_llm[0]["system"]


def test_unreleased_graded_item_withholds_feedback_2(stub_llm):
    """It names concepts the student never produced — an answer key for a retake."""
    out = _query_exam_results(_Repo(_rows(None, "exam")), "a1", "stud@x.edu",
                              for_student=True, settings=object(), org_id="org1")
    assert out["grade_released"] is False
    assert out["feedback_v2"] == ""
    assert "feedback_v2" not in out["question_results"][0]


def test_released_grade_shows_feedback_2(stub_llm):
    out = _query_exam_results(
        _Repo(_rows((0.84, {"overall_comment": "Nice"}, "released"), "exam")),
        "a1", "stud@x.edu", for_student=True, settings=object(), org_id="org1")
    assert out["question_results"][0]["feedback_v2"] == BODY


def test_professor_sees_feedback_2_before_release(stub_llm):
    out = _query_exam_results(_Repo(_rows(None, "exam")), "a1", "stud@x.edu",
                              for_student=False, settings=object(), org_id="org1")
    assert out["question_results"][0]["feedback_v2"] == BODY


def test_unfinished_session_generates_nothing(stub_llm):
    """Mid-exam the rubric gaps are the answer key; never generate, never spend."""
    out = _query_exam_results(_Repo(_rows(None, "practice", status="in_progress")),
                              "a1", "stud@x.edu", for_student=True,
                              settings=object(), org_id="org1")
    assert out["feedback_v2"] == ""
    assert stub_llm == []


def test_omitting_settings_costs_no_llm_call(stub_llm):
    """Callers that only need scores (analytics, tests) must not pay for prose."""
    out = _query_exam_results(_Repo(_rows(None, "practice")), "a1", "stud@x.edu",
                              for_student=True)
    assert out["feedback_v2"] == ""
    assert stub_llm == []


def test_cached_payload_is_served_without_a_second_call(stub_llm):
    cached = ({"questions": {"q1": "cached body"}, "overall": "cached overall"},)
    out = _query_exam_results(_Repo(_rows(None, "practice", cache=cached)),
                              "a1", "stud@x.edu", for_student=True,
                              settings=object(), org_id="org1")
    assert out["question_results"][0]["feedback_v2"] == "cached body"
    assert out["feedback_v2"] == "cached overall"
    assert stub_llm == []


def test_generated_payload_is_written_to_the_cache(stub_llm):
    repo = _Repo(_rows(None, "practice"))
    _query_exam_results(repo, "a1", "stud@x.edu", for_student=True,
                        settings=object(), org_id="org1")
    inserts = [c for c in repo.cursor_obj.calls if "INSERT INTO session_feedback_v2" in c[0]]
    assert len(inserts) == 1
    assert json.loads(inserts[0][1][3])["questions"]["q1"] == BODY


def test_no_cache_table_still_generates_the_real_narrative(stub_llm):
    """Ships without a migration: where session_feedback_v2 is absent, every load
    regenerates rather than falling back to the plainer deterministic prose."""
    rows = _rows(None, "practice")
    rows[7] = (None,)                     # to_regclass → table does not exist
    repo = _Repo(rows)
    out = _query_exam_results(repo, "a1", "stud@x.edu", for_student=True,
                              settings=object(), org_id="org1")
    assert out["question_results"][0]["feedback_v2"] == BODY
    assert len(stub_llm) == 1
    # No write attempted against a table that isn't there.
    assert not [c for c in repo.cursor_obj.calls if "INSERT INTO session_feedback_v2" in c[0]]


def test_model_failure_degrades_to_the_deterministic_body(monkeypatch):
    def _boom(*a, **kw):
        raise RuntimeError("bedrock down")

    monkeypatch.setattr(http_app, "call_bedrock", _boom)
    out = _query_exam_results(_Repo(_rows(None, "practice")), "a1", "stud@x.edu",
                              for_student=True, settings=object(), org_id="org1")
    body = out["question_results"][0]["feedback_v2"]
    assert "Equity beta" in body          # still names the real gap
    assert out["feedback_v2"]             # and still summarises the session


def test_question_without_a_rubric_gets_no_feedback_2(stub_llm):
    """No expected_path means nothing is known to be missing — say nothing."""
    bare = list(_turn())
    bare[8] = {}
    out = _query_exam_results(_Repo(_rows(None, "practice", turns=[tuple(bare)])),
                              "a1", "stud@x.edu", for_student=True,
                              settings=object(), org_id="org1")
    assert "feedback_v2" not in out["question_results"][0]
    assert stub_llm == []                 # nothing to phrase, so no call


def test_credit_from_an_earlier_probe_turn_is_not_lost(stub_llm):
    """Each turn stores only its OWN hits, so the diff must union across sub-turns;
    otherwise a concept produced on turn 1 is demanded again at the end."""
    turns = [_turn(nodes=("Financial leverage",), edges=()),
             _turn(nodes=("Equity beta",), edges=(0,))]
    _query_exam_results(_Repo(_rows(None, "practice", turns=turns)), "a1",
                        "stud@x.edu", for_student=True, settings=object(),
                        org_id="org1")
    user = stub_llm[0]["user"]
    needed = user.split("STILL NEEDED FOR FULL CREDIT:")[1]
    # Match the concept lines only: "Equity beta" also appears as an edge endpoint,
    # and that link genuinely is still missing.
    assert "name the concept: Equity beta" not in needed      # credited on turn 1
    assert "name the concept: Cost of equity" in needed       # never produced
    assert "Already credited - concepts: Financial leverage and Equity beta" in user


def test_withhold_strips_feedback_2_from_every_question():
    out = _withhold_unreleased({
        "score": 80, "feedback": "EDS 80/100", "feedback_v2": "needs X",
        "question_results": [{"question_id": "q1", "answer": "because Y",
                              "score": 80, "feedback": "good", "feedback_v2": "needs X"}],
    })
    assert out["feedback_v2"] == ""
    assert "feedback_v2" not in out["question_results"][0]
    assert out["question_results"][0]["answer"] == "because Y"
