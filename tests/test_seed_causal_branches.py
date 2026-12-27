"""Validate the seeded classes produce the brief's 'Done when' results, via the pure
analysis (no DB). Proves the plant before anyone runs the seed."""
from backend.app import seed_causal_branches as S
from backend.app.causal_links import build_branches


def _payload(spec, n):
    concepts, rel_labels, gen = spec
    relations = [{"src": s, "dst": d, "edge_type": "PREREQUISITE_FOR"} for s, d in rel_labels]
    rows = []
    for i in range(n):
        eds = gen()
        for c in concepts:
            v = float(eds[c["id"]])
            rows.append((f"s{i}", [c["id"]], {"node_score": v, "edge_score": v}))
    week_of = {c["id"]: c["week"] for c in concepts}
    return build_branches(rows, [{"id": c["id"], "label": c["label"]} for c in concepts],
                          relations, week_of=week_of, n_weeks=max(c["week"] for c in concepts))


def _link(p, src, dst):
    return next((l for l in p["links"] if l["src"] == src and l["dst"] == dst), None)


def test_A_planted_cause_gets_contributor_and_badge():
    p = _payload(S.spec_planted(1), 200)
    assert _link(p, "reg", "clim")["label"] == "likely_contributor"   # thick line
    clim = next(t for t in p["topics"] if t["concept_id"] == "clim")
    assert clim["weak"] and clim["review_first"] == "reg"             # Review-first badge -> reg


def test_B_ability_only_has_no_flagged_link():
    p = _payload(S.spec_ability(2), 200)
    link = _link(p, "reg", "clim")
    assert link["label"] not in ("likely_contributor", "weak_together")  # no badge
    clim = next(t for t in p["topics"] if t["concept_id"] == "clim")
    assert clim.get("review_first") is None


def test_C_decoy_points_to_real_not_decoy():
    p = _payload(S.spec_decoy(3), 200)
    assert _link(p, "zreal", "outcome")["label"] == "likely_contributor"
    assert _link(p, "xdecoy", "outcome")["label"] not in ("likely_contributor", "weak_together")
    out = next(t for t in p["topics"] if t["concept_id"] == "outcome")
    assert out["review_first"] == "zreal"


def test_D_small_class_is_all_not_enough_data():
    p = _payload(S.spec_planted(4), 30)
    assert p["links"] and all(l["label"] == "not_enough_data" for l in p["links"])  # dotted
    assert all(t.get("review_first") is None for t in p["topics"])                  # no badge
