"""Feedback 2: rubric diff, prompt composition, and deterministic fallbacks.

The diff is the part that must never be wrong — it decides what a student is told
they still owe. The phrasing is an LLM seam and is not asserted here beyond "the
selected items reach the prompt".
"""
from backend.app.feedback_v2 import (
    rubric_diff, recurring_gaps, parse_reply, fallback_answer_body,
    fallback_overall_body, build_prompt, build_user_message, FEEDBACK_V2_VERSION,
)


# The approved reference scenario (cost of equity / leverage), used throughout.
PATH = {
    "nodes": [
        {"label": "Financial leverage", "definition": "Debt in the capital structure."},
        {"label": "Equity beta", "definition": "Systematic risk borne by equity."},
        {"label": "Cost of equity", "definition": "Shareholders' required return."},
    ],
    "edges": [
        {"src": "Financial leverage", "dst": "Equity risk", "link_type": "INCREASES",
         "explanation": "Debt is a fixed claim ahead of equity, so residual cash flows swing more."},
        {"src": "Equity risk", "dst": "Equity beta", "link_type": "INCREASES",
         "explanation": "Wider swings in equity returns raise levered beta."},
        {"src": "Equity beta", "dst": "Cost of equity", "link_type": "INCREASES",
         "explanation": "CAPM prices higher beta as a higher required return."},
    ],
}


def test_diff_splits_earned_from_missing():
    d = rubric_diff(PATH, ["Financial leverage", "Cost of equity"], [0])
    assert [n["label"] for n in d["earned_nodes"]] == ["Financial leverage", "Cost of equity"]
    assert [n["label"] for n in d["missing_nodes"]] == ["Equity beta"]
    assert [e["index"] for e in d["earned_edges"]] == [0]
    assert [e["index"] for e in d["missing_edges"]] == [1, 2]
    assert d["complete"] is False
    assert d["scorable"] is True


def test_missing_edges_carry_the_stored_mechanism():
    """The narrative explains HOW, so the mechanism text must survive the diff."""
    d = rubric_diff(PATH, [], [])
    assert d["missing_edges"][1]["explanation"] == "Wider swings in equity returns raise levered beta."


def test_node_matching_ignores_case_and_spacing():
    """The examiner echoes labels as free text, so casing/spacing drifts."""
    d = rubric_diff(PATH, ["  financial   LEVERAGE ", "equity beta"], [])
    assert [n["label"] for n in d["missing_nodes"]] == ["Cost of equity"]


def test_unknown_detected_label_is_not_a_rubric_hit():
    """A novel extension is scored elsewhere; it must not mark a rubric node earned."""
    d = rubric_diff(PATH, ["Modigliani-Miller"], [])
    assert len(d["missing_nodes"]) == 3
    assert d["earned_nodes"] == []


def test_edges_are_matched_by_index_not_label():
    """Two edges share 'Equity beta'; a label match would credit the wrong link."""
    d = rubric_diff(PATH, [], [2])
    assert [e["index"] for e in d["earned_edges"]] == [2]
    assert [e["index"] for e in d["missing_edges"]] == [0, 1]


def test_malformed_edge_indices_are_skipped_not_fatal():
    d = rubric_diff(PATH, [], [0, None, "x", 1])
    assert [e["index"] for e in d["earned_edges"]] == [0, 1]


def test_complete_when_everything_demonstrated():
    d = rubric_diff(PATH, ["Financial leverage", "Equity beta", "Cost of equity"], [0, 1, 2])
    assert d["complete"] is True
    assert "full chain" in fallback_answer_body(d)


def test_empty_rubric_is_not_scorable_and_yields_no_body():
    """A question with no expected_path has nothing to say — suppress, don't claim
    the student covered everything."""
    for empty in ({}, None, {"nodes": [], "edges": []}):
        d = rubric_diff(empty, ["anything"], [0])
        assert d["scorable"] is False
        assert d["complete"] is False
        assert fallback_answer_body(d) == ""


def test_fallback_body_names_the_missing_items():
    body = fallback_answer_body(rubric_diff(PATH, ["Financial leverage"], [0]))
    assert "Equity beta" in body
    assert "Financial leverage" in body
    # Never leaks the scoring vocabulary at a student.
    for banned in ("pts", "points", "node", "edge", "EDS"):
        assert banned not in body


def test_recurring_gaps_only_counts_repeats_most_frequent_first():
    diffs = [
        {"missing_nodes": [{"label": "Equity beta"}, {"label": "WACC"}]},
        {"missing_nodes": [{"label": "Equity beta"}, {"label": "WACC"}]},
        {"missing_nodes": [{"label": "Equity beta"}, {"label": "Duration"}]},
    ]
    assert recurring_gaps(diffs) == ["Equity beta", "WACC"]   # Duration hit once


def test_overall_fallback_surfaces_recurring_gaps():
    body = fallback_overall_body({"answered": 4, "total": 5,
                                  "recurring_gaps": ["Equity beta"]})
    assert "4 of 5" in body
    assert "Equity beta" in body


def test_user_message_carries_every_missing_item_to_the_model():
    items = [{"question_id": "q1", "question_text": "Why does cost of equity rise?",
              "answer": "More debt makes it riskier.",
              "diff": rubric_diff(PATH, ["Financial leverage"], [0])}]
    msg = build_user_message(items, {"answered": 1, "total": 1, "recurring_gaps": []})
    assert "QUESTION_ID: q1" in msg
    assert "Equity beta" in msg
    assert "Cost of equity" in msg
    assert "Wider swings in equity returns raise levered beta." in msg
    assert "More debt makes it riskier." in msg


def test_prompt_forbids_points_and_invented_requirements():
    p = build_prompt()
    assert "Do NOT decide what is missing" in p
    assert "Never mention points" in p
    assert "NO markdown" in p


def test_parse_reply_drops_junk_entries():
    out = parse_reply({"questions": {"q1": "good body", "q2": "", "q3": None, "q4": 7},
                       "overall": "  summary  "})
    assert out["questions"] == {"q1": "good body"}
    assert out["overall"] == "summary"


def test_parse_reply_survives_a_non_dict():
    for junk in (None, "text", [], 3):
        assert parse_reply(junk) == {"questions": {}, "overall": ""}


def test_version_is_an_int_so_cached_rows_can_be_invalidated():
    assert isinstance(FEEDBACK_V2_VERSION, int)
