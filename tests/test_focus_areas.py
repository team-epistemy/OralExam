"""S-C-5.3 — the student's weak areas are named as specific sub-topics.

The student Results endpoint derives `focus_areas` from session_summary().weak,
which must name the specific concept sub-topics (via the graph's labels), lowest
first, at most two — never a single broad topic label. This pins that pure core.
"""
from backend.app.performance import session_summary, compute_eds  # noqa: F401


def _comp(node, edge):
    return {"node_score": node, "edge_score": edge}


LABELS = {
    "bond-valuation": "Bond Valuation",
    "capm": "CAPM",
    "npv": "Net Present Value",
}


def test_two_weak_subtopics_named_specifically_lowest_first():
    # Two deliberately-weak sub-topics + one strong. Each turn probes one concept.
    turns = [
        (["bond-valuation"], _comp(0.1, 0.1)),   # weakest
        (["capm"], _comp(0.25, 0.2)),            # also weak, but above bond
        (["npv"], _comp(0.9, 0.9)),              # strong — must not appear
    ]
    summ = session_summary(turns, LABELS, bar=0.5)
    weak = summ["weak"]
    assert weak == ["Bond Valuation", "CAPM"]          # specific labels, lowest-first
    assert "Net Present Value" not in weak
    # capped at two even if a third were weak
    assert len(weak) <= 2


def test_weak_uses_specific_label_not_raw_slug():
    turns = [(["bond-valuation"], _comp(0.1, 0.1))]
    summ = session_summary(turns, LABELS, bar=0.5)
    assert summ["weak"] == ["Bond Valuation"]          # not the kebab slug
    assert "bond-valuation" not in summ["weak"]


def test_falls_back_to_concept_id_when_no_label_map():
    # Without a graph label map, the specific concept id is still a sub-topic (not a
    # broad topic), so it is acceptable as the named focus area.
    turns = [(["bond-valuation"], _comp(0.1, 0.1))]
    summ = session_summary(turns, {}, bar=0.5)
    assert summ["weak"] == ["bond-valuation"]
