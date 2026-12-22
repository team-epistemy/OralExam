"""Unit tests for the anonymized practice-performance aggregation."""
from backend.app.performance import (
    aggregate_performance, per_student_view, drill_subtopics, session_summary,
    participation_metrics,
)


def _aspect(out, key):
    return next(a for a in out["aspects"] if a["key"] == key)


def _topic(out, label):
    return next(t for t in out["topics"] if t["label"] == label)


ROWS = [
    ("s1", ["littles-law"], {"node_score": 0.9, "edge_score": 0.8, "gen_score": 0.3, "r_gate": 1.0}),
    ("s1", ["cycle-time"],  {"node_score": 0.6, "edge_score": 0.2, "gen_score": 0.0, "r_gate": 0.9}),
    ("s2", ["littles-law"], {"node_score": 0.4, "edge_score": 0.1, "gen_score": 0.0, "r_gate": 0.5}),
]
LABELS = {"littles-law": "Little's Law", "cycle-time": "Cycle Time"}


def test_aspect_percentages_and_averages():
    out = aggregate_performance(ROWS, LABELS, bar=0.5)
    assert out["practice_takers"] == 2
    assert out["bar"] == 0.5
    # recall = node: s1 avg (0.9+0.6)/2=0.75 (>=bar), s2 avg 0.4 (<bar) → 1/2 students; class avg 0.575
    assert _aspect(out, "recall")["pct_students"] == 0.5
    assert _aspect(out, "recall")["avg_score"] == 0.575
    # application = edge: s1 avg 0.5 (>=bar), s2 0.1 → 0.5; class avg 0.3
    assert _aspect(out, "application") == {"key": "application", "label": "Application",
        "description": "Connected and applied concepts (incl. case scenarios)",
        "pct_students": 0.5, "avg_score": 0.3}
    # Novel Insight (gen) and Authenticity (r_gate) are no longer rubric aspects.
    assert not any(a["key"] in ("depth", "authenticity") for a in out["aspects"])


def test_topic_coverage_and_labels():
    out = aggregate_performance(ROWS, LABELS, bar=0.5)
    ll = _topic(out, "Little's Law")
    assert ll["pct_students"] == 0.5      # s1 demonstrated (0.9), s2 didn't (0.4) → 1/2
    assert ll["n_attempted"] == 2
    assert ll["avg_score"] == 0.65
    ct = _topic(out, "Cycle Time")
    assert ct["pct_students"] == 0.5      # 1 of 2 takers demonstrated; only s1 attempted
    assert ct["n_attempted"] == 1
    assert ct["avg_score"] == 0.6


def test_topic_named_vs_mastered_split():
    # NAMED = node_score >= bar; MASTERED = compute_eds(node,edge) >= bar.
    # littles-law: s1 eds=0.4*0.9+0.6*0.8=0.84 (>=bar), s2 eds=0.4*0.4+0.6*0.1=0.22 (<bar)
    # cycle-time:  s1 eds=0.4*0.6+0.6*0.2=0.36 (<bar)
    out = aggregate_performance(ROWS, LABELS, bar=0.5)
    ll = _topic(out, "Little's Law")
    assert ll["pct_named"] == 0.5 and ll["pct_mastered"] == 0.5
    assert ll["avg_named"] == 0.65 and ll["avg_mastered"] == 0.53   # (0.84+0.22)/2
    ct = _topic(out, "Cycle Time")
    assert ct["pct_named"] == 0.5 and ct["pct_mastered"] == 0.0     # named yes, not mastered
    assert ct["avg_mastered"] == 0.36


def test_empty_rows_yield_zeroed_stats():
    out = aggregate_performance([], LABELS)
    assert out["practice_takers"] == 0
    assert out["topics"] == []
    assert all(a["pct_students"] == 0.0 and a["avg_score"] == 0.0 for a in out["aspects"])
    assert [a["key"] for a in out["aspects"]] == ["recall", "application"]


def test_concept_ids_as_json_string_is_parsed():
    out = aggregate_performance(
        [("s1", '["littles-law"]', {"node_score": 0.8})], LABELS, bar=0.5)
    assert _topic(out, "Little's Law")["pct_students"] == 1.0


def test_unmapped_topic_falls_back_to_raw_key():
    out = aggregate_performance(
        [("s1", ["mystery-concept"], {"node_score": 0.9})], {}, bar=0.5)
    assert _topic(out, "mystery-concept")["pct_students"] == 1.0


def test_non_dict_components_are_skipped():
    out = aggregate_performance(
        [("s1", ["x"], None), ("s2", ["x"], {"node_score": 0.9})], {}, bar=0.5)
    assert out["practice_takers"] == 1  # s1's None row contributed no student


def test_topic_band_and_evidence_flag():
    from backend.app.performance import mastery_band
    assert mastery_band(0.8) == "well_understood"
    assert mastery_band(0.5) == "developing"
    assert mastery_band(0.2) == "needs_revision"
    # littles-law: 1 of 2 mastered (0.5 pct) → developing; n_attempted=2 < default 3 → low_evidence
    out = aggregate_performance(ROWS, LABELS, bar=0.5)
    ll = _topic(out, "Little's Law")
    assert ll["band"] == "developing"
    assert ll["low_evidence"] is True
    # with min_evidence=1, not low
    out2 = aggregate_performance(ROWS, LABELS, bar=0.5, min_evidence=1)
    assert _topic(out2, "Little's Law")["low_evidence"] is False


# ── Gap ranking, class-even guard, participation (P-P-1.1 / 1.2 / 5.2) ──────
_HIGH = {"node_score": 1.0, "edge_score": 1.0}   # eds = 1.0, mastered
_LOW = {"node_score": 0.1, "edge_score": 0.0}    # eds = 0.04, not mastered


def _mk(topic_mastery):
    """Build rows from {topic_label: [per-student mastered bool]} over a shared pool."""
    rows = []
    for topic, flags in topic_mastery.items():
        for i, mastered in enumerate(flags):
            rows.append((f"s{i}", [topic], dict(_HIGH if mastered else _LOW)))
    return rows


def test_gaps_capped_at_three_weakest_first():  # P-P-1.1
    rows = _mk({
        "T_strong": [True, True, True, True],    # 1.0
        "T_c":      [True, True, False, False],  # 0.5
        "T_a":      [True, False, False, False], # 0.25
        "T_b":      [True, False, False, False], # 0.25
        "T_weak":   [False, False, False, False],# 0.0 (seeded weakness)
    })
    out = aggregate_performance(rows, {}, bar=0.5, min_evidence=1, min_participants=2)
    gaps = out["gaps"]
    assert len(gaps) == 3                         # capped at the top three
    assert gaps[0]["label"] == "T_weak"           # weakest first; seeded weakness surfaces
    labels = [g["label"] for g in gaps]
    assert "T_weak" in labels and "T_c" not in labels  # the 0.5 topic is edged out
    assert out["class_even"] is False


def test_even_class_suppresses_gap_ranking():  # P-P-1.2
    rows = _mk({
        "T1": [True, True, False, False],   # all three topics at 0.5 → uniform
        "T2": [True, True, False, False],
        "T3": [True, True, False, False],
    })
    out = aggregate_performance(rows, {}, bar=0.5, min_evidence=1, min_participants=2)
    assert out["class_even"] is True
    assert out["gaps"] == []
    assert out["spread"] == 0.0


def test_participation_representativeness_flag():  # P-P-5.2
    rows = _mk({"T1": [True, True, False, False]})   # 4 distinct students
    low = aggregate_performance(rows, {}, bar=0.5, min_evidence=1)   # default floor 25
    assert low["representative"] is False
    assert low["min_participants"] == 25
    ok = aggregate_performance(rows, {}, bar=0.5, min_evidence=1, min_participants=2)
    assert ok["representative"] is True


# ── Per-student view: lowest-first + concept-graph summary (P-P-3.1) ─────────
def test_per_student_view_orders_lowest_first():
    rows = [
        ("high", ["t1"], {"node_score": 1.0, "edge_score": 1.0}),   # mastery 1.0
        ("low", ["t1"], {"node_score": 0.1, "edge_score": 0.0}),    # mastery 0.04
        ("mid", ["t1"], {"node_score": 0.6, "edge_score": 0.5}),    # mastery 0.54
    ]
    view = per_student_view(rows, {"t1": "Topic 1"})
    assert [s["student_id"] for s in view] == ["low", "mid", "high"]  # lowest first
    assert view[0]["band"] == "needs_revision"
    assert view[2]["band"] == "well_understood"


def test_per_student_view_summary_names_strong_and_weak_concepts():
    rows = [
        ("s1", ["strong-topic"], {"node_score": 1.0, "edge_score": 1.0}),  # eds 1.0 strong
        ("s1", ["weak-topic"], {"node_score": 0.1, "edge_score": 0.0}),    # eds 0.04 weak
    ]
    view = per_student_view(rows, {"strong-topic": "Valuation", "weak-topic": "CAPM"})
    assert len(view) == 1
    s = view[0]
    assert "Valuation" in s["strong"] and "CAPM" in s["weak"]
    assert s["summary"] == "Strong on Valuation; needs work on CAPM."


def test_per_student_view_handles_no_evidence():
    assert per_student_view([], {}) == []
    only_bad = per_student_view([("s1", ["t"], None)], {})
    assert only_bad == []


# ── Sub-topic drill tracked across modules (P-P-1.4) ─────────────────────────
def test_drill_subtopics_tracks_mastery_across_modules():
    rows = [
        # sub-topic "npv": weak overall, but shows an upward trend across modules
        ("s1", ["npv"], {"node_score": 0.1, "edge_score": 0.0}, "M1"),   # M1: 0/2 mastered
        ("s2", ["npv"], {"node_score": 0.1, "edge_score": 0.0}, "M1"),
        ("s1", ["npv"], {"node_score": 1.0, "edge_score": 1.0}, "M2"),   # M2: 1/2 mastered
        ("s2", ["npv"], {"node_score": 0.1, "edge_score": 0.0}, "M2"),
        # sub-topic "irr": strong throughout
        ("s1", ["irr"], {"node_score": 1.0, "edge_score": 1.0}, "M1"),
        ("s2", ["irr"], {"node_score": 1.0, "edge_score": 1.0}, "M1"),
    ]
    out = drill_subtopics(rows, {"npv": "NPV", "irr": "IRR"}, bar=0.5, min_evidence=1)
    assert [t["label"] for t in out] == ["NPV", "IRR"]  # weakest overall first
    npv = out[0]
    series = {m["module"]: m["pct_mastered"] for m in npv["by_module"]}
    assert series == {"M1": 0.0, "M2": 0.5}             # tracked across modules (upward)
    assert [m["module"] for m in npv["by_module"]] == ["M1", "M2"]  # module order


def test_drill_subtopics_marks_low_evidence():
    rows = [("s1", ["x"], {"node_score": 0.9, "edge_score": 0.9}, "M1")]
    out = drill_subtopics(rows, {"x": "X"}, bar=0.5, min_evidence=3)
    assert out[0]["low_evidence"] is True
    assert out[0]["by_module"][0]["low_evidence"] is True


# ── Per-session roster summary (P-P-3.1 roster row) ──────────────────────────
def test_session_summary_band_and_concept_summary():
    turns = [
        (["valuation"], {"node_score": 1.0, "edge_score": 1.0}),   # strong
        (["capm"], {"node_score": 0.1, "edge_score": 0.0}),        # weak
    ]
    s = session_summary(turns, {"valuation": "Valuation", "capm": "CAPM"})
    assert "Valuation" in s["strong"] and "CAPM" in s["weak"]
    assert s["summary"] == "Strong on Valuation; needs work on CAPM."
    assert s["band"] in ("well_understood", "developing", "needs_revision")


def test_session_summary_empty_turns():
    s = session_summary([], {})
    assert s["summary"] == "Not enough evidence yet."
    assert s["strong"] == [] and s["weak"] == []


# ── participation instrumentation (T-I-1.1) ─────────────────────────────────
def _sess(aid, sid, status="active", title=None, created=None):
    return {"assignment_id": aid, "student_id": sid, "status": status,
            "assignment_title": title or f"Check {aid}", "created_at": created}


def test_participation_separates_starters_completers_repeat_per_check():
    rows = [
        _sess("a1", "s1@x.edu", "completed"),
        _sess("a1", "s2@x.edu", "active"),
        _sess("a1", "s2@x.edu", "abandoned"),   # s2 started twice => repeat
        _sess("a1", "S1@X.edu", "active"),       # same student, case-insensitive => still 1 starter, repeat
    ]
    out = participation_metrics(rows)
    c = out["checks"][0]
    assert c["starters"] == 2            # s1, s2 (case-folded)
    assert c["completers"] == 1          # s1 only
    assert c["repeat"] == 2              # both s1 and s2 have >=2 sessions
    assert c["completion_rate"] == 0.5


def test_participation_returning_students_across_checks():
    rows = [
        _sess("a1", "s1@x.edu", "completed", created=1),
        _sess("a1", "s2@x.edu", "completed", created=1),
        _sess("a2", "s1@x.edu", "active", created=2),   # s1 active in 2 checks => returning
    ]
    out = participation_metrics(rows)
    assert out["totals"]["unique_students"] == 2
    assert out["totals"]["returning_students"] == 1     # s1
    assert out["totals"]["checks"] == 2


def test_participation_orders_checks_chronologically():
    rows = [
        _sess("late", "s1@x.edu", created=2, title="Later"),
        _sess("early", "s1@x.edu", created=1, title="Earlier"),
    ]
    out = participation_metrics(rows)
    assert [c["assignment_id"] for c in out["checks"]] == ["early", "late"]


def test_participation_empty_and_blank_ids():
    assert participation_metrics([]) == {
        "checks": [], "totals": {"checks": 0, "unique_students": 0, "returning_students": 0}}
    # blank student ids are ignored, not counted as a starter
    out = participation_metrics([_sess("a1", "  ")])
    assert out["checks"] == [] and out["totals"]["unique_students"] == 0
