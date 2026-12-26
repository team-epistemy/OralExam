"""Unit tests for the causal-branch analysis. Copy to tests/ with causal_links.py in backend/app/."""
import math
import random

from backend.app import causal_links as C


def seeded_class(n, drop=0.5, z_weaker=0.0, seed=0):
    """Rows for topics X, Z, Y and ten others. drop = how much being weak on X cuts the
    chance of knowing Y. Two questions per topic, 15% lucky guess, 10% slip."""
    rng = random.Random(seed)
    shifts = [rng.uniform(-0.7, 0.7) for _ in range(10)]
    rows = []
    for s in range(n):
        ability = rng.gauss(0, 1)
        chance = lambda shift: 1 / (1 + math.exp(-(1.2 * ability + shift)))
        knows = {"x": rng.random() < chance(0), "z": rng.random() < chance(-z_weaker)}
        knows["y"] = rng.random() < min(0.98, max(0.02, chance(0) - (0 if knows["x"] else drop)))
        for i, sh in enumerate(shifts):
            knows[f"o{i}"] = rng.random() < chance(sh)
        for topic, k in knows.items():
            for _ in range(2):
                right = 1.0 if rng.random() < (0.90 if k else 0.15) else 0.0
                rows.append((f"s{s}", [topic], {"node_score": right, "edge_score": right}))
    return rows


LINKS = [("x", "y"), ("z", "y")]


def run(n, **kw):
    out = []
    for seed in range(20):
        res = C.analyse_links(C.student_scores(seeded_class(n, seed=seed, **kw)), LINKS)
        out.append({r["src"]: r for r in res})
    return out


def flagged(runs):
    return sum(r["x"]["label"] == C.CONTRIBUTOR for r in runs)


# ── The four seeded classes from the sprint plan ────────────────────────────
def test_planted_cause_is_found():
    assert flagged(run(200)) >= 18


def test_ability_only_is_rarely_flagged():
    assert flagged(run(200, drop=0.0)) <= 3


def test_decoy_ranks_below_the_real_cause():
    runs = run(200, z_weaker=0.5)
    assert sum(r["x"]["held_back"] > r["z"]["held_back"] for r in runs) >= 18


def test_small_class_never_names_a_cause():
    assert all(r["x"]["label"] == C.NOT_ENOUGH for r in run(30))


# ── Inputs ──────────────────────────────────────────────────────────────────
def test_relations_by_label_join_to_questions_by_id():
    canonical, label_of = C.concept_index([{"id": "c1", "label": "CAPM Beta"}, {"label": "WACC"}])
    rel = [{"src": "CAPM beta", "dst": "WACC", "edge_type": "PREREQUISITE_FOR"}]
    assert C.prerequisite_links(rel, canonical) == [("c1", "WACC")]
    assert label_of["c1"] == "CAPM Beta"


def test_only_prerequisite_edge_types_count():
    rel = [{"src": "a", "dst": "b", "edge_type": t} for t in ("CONTRASTS_WITH", "IS_A", "CO_REQUIRED_WITH")]
    assert C.prerequisite_links(rel, {}) == []


def test_topic_mastery_is_out_of_students_who_attempted_it():
    good = {"node_score": 1.0, "edge_score": 1.0}
    rows = [(f"s{i}", ["common"], good) for i in range(10)] + [(f"s{i}", ["rare"], good) for i in range(4)]
    out = C.build_branches(rows, [], [])
    rare = next(t for t in out["topics"] if t["concept_id"] == "rare")
    assert rare["pct_mastered"] == 1.0 and rare["n_attempted"] == 4 and not rare["weak"]


# ── Privacy, ranking, payload ───────────────────────────────────────────────
def test_payload_hides_counts_for_small_groups_and_has_no_student_ids():
    rel = [{"src": "x", "dst": "y", "edge_type": "PREREQUISITE_FOR"}]
    out = C.build_branches(seeded_class(30), [], rel)
    link = out["links"][0]
    assert link["label"] == C.NOT_ENOUGH
    assert all(link[k] is None for k in ("n", "weak_src", "weak_dst", "weak_both", "effect", "low", "held_back"))
    assert "s1" not in repr(out)


def test_review_first_follows_flagged_links_upstream_and_survives_cycles():
    r = lambda s, d, held, label=C.CONTRIBUTOR: {"src": s, "dst": d, "held_back": held, "label": label}
    res = [r("beta", "unlever", 20), r("unlever", "rate", 15), r("wacc", "rate", 30, C.NO_LINK)]
    assert C.review_first("rate", res) == "beta"
    assert C.review_first("beta", res) is None
    assert C.review_first_overall(res) == "beta"
    assert C.review_first("a", [r("b", "a", 5), r("a", "b", 5)]) == "b"
    assert C.review_first_overall([]) is None


def test_group_weeks():
    assert C.group_weeks(13) == [(1, 5), (6, 9), (10, 13)]
    assert C.group_weeks(8) == [(1, 4), (5, 8)]
    assert C.group_weeks(3) == [(1, 3)] and C.group_weeks(0) == []


import datetime as _dt
def test_weeks_from_sessions_groups_same_iso_week():
    s = [{"session_date": _dt.date(2026, 1, 5), "created_at": 1, "in_scope_concepts": ["a", "b"]},
         {"session_date": _dt.date(2026, 1, 7), "created_at": 2, "in_scope_concepts": ["b", "c"]},
         {"session_date": _dt.date(2026, 1, 13), "created_at": 3, "in_scope_concepts": ["d"]}]
    week_of, n = C.weeks_from_sessions(s)
    assert week_of == {"a": 1, "b": 1, "c": 1, "d": 2} and n == 2   # b's first week wins

def test_weeks_from_sessions_empty():
    assert C.weeks_from_sessions([]) == ({}, 0)
