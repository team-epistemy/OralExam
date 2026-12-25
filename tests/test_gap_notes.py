"""Unit tests for gap-note analysis (P-P-2.1).

Covers the deterministic halves — the prerequisite graph walk and the error
counting/aggregation + composition. The LLM categorization that feeds
cluster_errors is evaluated separately (eval set), not asserted here.
"""
from backend.app.gap_notes import prereq_trace, cluster_errors, compose_gap_note, upstream_concepts


# ── prereq_trace ────────────────────────────────────────────────────────────
# Graph: tvm -> npv -> irr  (src enables dst). So prerequisites of irr are npv, then tvm.
REL = [
    {"src": "tvm", "dst": "npv", "edge_type": "PREREQUISITE"},
    {"src": "npv", "dst": "irr", "edge_type": "PREREQUISITE"},
    {"src": "capm", "dst": "irr", "edge_type": "RELATED_TO"},
]


def test_prereq_trace_finds_weak_upstream_nearest_first():
    mastery = {"npv": 0.3, "tvm": 0.2, "capm": 0.9}
    out = prereq_trace("irr", REL, mastery, target=0.6)
    assert [w["concept_id"] for w in out] == ["npv", "tvm"]  # depth 1 then depth 2
    assert out[0]["depth"] == 1 and out[1]["depth"] == 2


def test_prereq_trace_skips_mastered_prereqs():
    mastery = {"npv": 0.8, "tvm": 0.2}  # npv is fine; tvm (2 hops up) is weak
    out = prereq_trace("irr", REL, mastery, target=0.6)
    assert [w["concept_id"] for w in out] == ["tvm"]


def test_prereq_trace_edge_type_filter():
    mastery = {"npv": 0.3, "capm": 0.1}
    out = prereq_trace("irr", REL, mastery, target=0.6, edge_types={"PREREQUISITE"})
    # capm reaches irr only via RELATED_TO, which is filtered out
    assert [w["concept_id"] for w in out] == ["npv"]


def test_prereq_trace_is_cycle_safe():
    cyclic = [{"src": "a", "dst": "b"}, {"src": "b", "dst": "a"}]
    out = prereq_trace("a", cyclic, {"a": 0.1, "b": 0.1}, target=0.6)
    assert [w["concept_id"] for w in out] == ["b"]  # 'a' is the start, not revisited


# ── upstream_concepts (S-R-1.2 prerequisite prompts) ─────────────────────────
def test_upstream_concepts_finds_prereqs_outside_scope_nearest_first():
    # tvm -> npv -> irr ; capm -> irr. Scope = {irr}. Prereqs: npv (d1), capm (d1), tvm (d2).
    out = upstream_concepts(["irr"], REL, max_n=2)
    assert out == ["npv", "capm"]            # nearest first, capped at 2


def test_upstream_concepts_excludes_in_scope():
    # Scope already includes npv → it must not be returned as its own prerequisite.
    out = upstream_concepts(["irr", "npv"], REL, max_n=3)
    assert "npv" not in out and "irr" not in out
    assert out == ["capm", "tvm"]


def test_upstream_concepts_cap_and_cycle_safe():
    cyclic = [{"src": "a", "dst": "b"}, {"src": "b", "dst": "a"}]
    assert upstream_concepts(["a"], cyclic, max_n=5) == ["b"]
    assert upstream_concepts(["irr"], REL, max_n=0) == []


# ── cluster_errors ──────────────────────────────────────────────────────────
def test_cluster_errors_counts_and_orders_by_frequency():
    rows = [
        {"cause": "confuses NPV sign", "excerpt": "e1", "student_id": "s1"},
        {"cause": "confuses NPV sign", "excerpt": "e2", "student_id": "s2"},
        {"cause": "ignores discounting", "excerpt": "e3", "student_id": "s3"},
    ]
    out = cluster_errors(rows)
    assert out[0]["cause"] == "confuses NPV sign"
    assert out[0]["count"] == 2 and out[0]["students"] == 2
    assert out[1]["cause"] == "ignores discounting"


def test_cluster_errors_caps_evidence_and_dedupes():
    rows = [
        {"cause": "x", "excerpt": "same", "student_id": "s1"},
        {"cause": "x", "excerpt": "same", "student_id": "s2"},
        {"cause": "x", "excerpt": "other", "student_id": "s3"},
        {"cause": "x", "excerpt": "third", "student_id": "s4"},
    ]
    out = cluster_errors(rows, max_evidence=2)
    assert out[0]["count"] == 4 and out[0]["students"] == 4
    assert out[0]["evidence"] == ["same", "other"]  # deduped, capped at 2


def test_cluster_errors_ignores_blank_cause():
    rows = [{"cause": "", "excerpt": "e"}, {"cause": "  ", "excerpt": "e"}]
    assert cluster_errors(rows) == []


# ── compose_gap_note ────────────────────────────────────────────────────────
def test_compose_prefers_prereq_cause_in_headline():
    note = compose_gap_note(
        "IRR", mastery=0.3,
        weak_prereqs=[{"concept_id": "npv", "mastery": 0.3, "depth": 1}],
        clusters=[{"cause": "sign error", "count": 5, "students": 5, "evidence": ["e"]}],
        label_of={"npv": "Net Present Value"},
    )
    assert note["below_target"] is True
    assert "Net Present Value" in note["headline"]
    assert note["prereq_causes"][0]["label"] == "Net Present Value"
    assert "Most common reasoning error: sign error" in note["summary"]


def test_compose_falls_back_to_error_cluster_when_no_prereq():
    note = compose_gap_note(
        "IRR", mastery=0.2, weak_prereqs=[],
        clusters=[{"cause": "ignores discounting", "count": 4, "students": 3, "evidence": []}],
    )
    assert note["headline"] == "Recurring error: ignores discounting (3 students)."


def test_compose_above_target_is_not_flagged():
    note = compose_gap_note("IRR", mastery=0.8, weak_prereqs=[], clusters=[])
    assert note["below_target"] is False
    assert "at or above" in note["headline"]


# ── reconciled wrappers (brief #1 edge-types, #2 id/label) ────────────────────
from backend.app.gap_notes import prereq_trace_reconciled, upstream_concepts_reconciled

# concepts carry id + label; graph edges use LABELS; questions/mastery use IDS.
_CONCEPTS = [{"id": "tvm", "label": "TVM"}, {"id": "npv", "label": "NPV"},
             {"id": "irr", "label": "IRR"}]
_REL_LABELS = [
    {"src": "TVM", "dst": "NPV", "edge_type": "PREREQUISITE_FOR"},
    {"src": "NPV", "dst": "IRR", "edge_type": "ENABLES"},
    {"src": "Finance", "dst": "IRR", "edge_type": "IS_A"},          # must NOT count
]
_MASTERY_IDS = {"tvm": 0.3, "npv": 0.4, "irr": 0.2}


def test_reconciled_trace_matches_id_against_label_edges():
    # Plain trace (id vs label edges) finds nothing — the bug the wrapper fixes.
    assert prereq_trace("irr", _REL_LABELS, _MASTERY_IDS, target=0.6,
                        edge_types={"PREREQUISITE_FOR", "ENABLES"}) == []
    out = prereq_trace_reconciled("irr", _CONCEPTS, _REL_LABELS, _MASTERY_IDS, target=0.6)
    assert [w["concept_id"] for w in out] == ["npv", "tvm"]   # nearest first, canonical ids


def test_reconciled_trace_excludes_non_prerequisite_edges():
    out = prereq_trace_reconciled("irr", _CONCEPTS, _REL_LABELS, _MASTERY_IDS, target=0.6)
    assert all(w["concept_id"] != "Finance" for w in out)     # IS_A never a cause


def test_reconciled_upstream_concepts_reconciles_and_filters():
    out = upstream_concepts_reconciled(["irr"], _CONCEPTS, _REL_LABELS, max_n=5)
    assert out == ["npv", "tvm"]                               # IS_A 'Finance' excluded
