"""Gap-note analysis (P-P-2.1): for a sub-topic below the mastery target, name the
likely cause — traced through weak prerequisites and recurring reasoning errors —
with counts and representative transcript excerpts.

This module is web-free and deterministic (import-light, unit-tested). The one
non-deterministic step — categorizing free-text transcripts into reasoning-error
buckets — is an LLM seam that lives in the caller: it hands us already-categorized
rows and we aggregate/compose. That boundary keeps the counting + composition
testable and the LLM step evaluable separately (it needs an eval set, not an
assertion).
"""
from __future__ import annotations

from collections import defaultdict
from typing import Iterable

from backend.app.causal_links import PREREQ_EDGE_TYPES, _canon, concept_index
from backend.constants import GAP_TARGET


def prereq_trace(concept_id, relations, mastery_of, target: float = GAP_TARGET,
                 max_depth: int = 3, edge_types: set | None = None) -> list:
    """Weak upstream concepts feeding ``concept_id``.

    ``relations``: concept-graph edges as ``{src, dst, edge_type}`` dicts, where an
    edge ``src → dst`` means src is a prerequisite of (enables / precedes) dst. The
    prerequisites of X are therefore the ``src`` of every edge whose ``dst`` is X;
    we walk that upstream, cycle-safe and depth-bounded.

    ``mastery_of``: ``{concept_id: mastery 0..1}``. Returns the upstream concepts
    whose mastery is below ``target`` — these are the candidate root causes —
    nearest first (shallower depth first, then weaker). ``edge_types`` optionally
    restricts which edge types count as prerequisite links (None = all).
    """
    # Incoming map: dst -> [src, ...] (src is the prerequisite of dst).
    incoming: dict = defaultdict(list)
    for r in relations or []:
        src, dst = r.get("src"), r.get("dst")
        if src is None or dst is None:
            continue
        if edge_types is not None and (r.get("edge_type") or r.get("link_type")) not in edge_types:
            continue
        incoming[str(dst)].append(str(src))

    weak, seen = [], {str(concept_id)}
    frontier = [(str(concept_id), 0)]
    while frontier:
        node, depth = frontier.pop(0)
        if depth >= max_depth:
            continue
        for pre in incoming.get(node, []):
            if pre in seen:
                continue
            seen.add(pre)
            m = mastery_of.get(pre)
            if m is not None and m < target:
                weak.append({"concept_id": pre, "mastery": round(float(m), 3), "depth": depth + 1})
            frontier.append((pre, depth + 1))
    weak.sort(key=lambda w: (w["depth"], w["mastery"], w["concept_id"]))
    return weak


def upstream_concepts(scope_ids, relations, max_n: int = 2, max_depth: int = 3,
                      edge_types: set | None = None) -> list:
    """Prerequisite concepts upstream of a set of in-scope concepts (S-R-1.2).

    Given the concepts a check covers (``scope_ids``) and the graph ``relations``
    (``{src, dst}`` where src is a prerequisite of dst), walk upstream to find the
    prerequisite concepts from earlier material that feed this check — nearest first,
    excluding anything already in scope. Cycle-safe, depth-bounded. Returns up to
    ``max_n`` concept ids, for seeding "prerequisite review" prompts.
    """
    # Preserve input order for determinism (a set would make BFS order arbitrary).
    ordered_scope, scope = [], set()
    for s in (scope_ids or []):
        s = str(s)
        if s not in scope:
            scope.add(s)
            ordered_scope.append(s)
    incoming: dict = defaultdict(list)
    for r in relations or []:
        src, dst = r.get("src"), r.get("dst")
        if src is None or dst is None:
            continue
        if edge_types is not None and (r.get("edge_type") or r.get("link_type")) not in edge_types:
            continue
        incoming[str(dst)].append(str(src))

    out, seen = [], set(scope)
    frontier = [(s, 0) for s in ordered_scope]
    while frontier and len(out) < max_n:
        node, depth = frontier.pop(0)
        if depth >= max_depth:
            continue
        for pre in incoming.get(node, []):
            if pre in seen:
                continue
            seen.add(pre)
            out.append(pre)
            frontier.append((pre, depth + 1))
            if len(out) >= max_n:
                break
    return out[:max_n]


def cluster_errors(categorized: Iterable[dict], max_evidence: int = 2) -> list:
    """Group categorized reasoning errors into clusters with counts + evidence.

    ``categorized``: rows of ``{cause, excerpt, student_id}`` (the LLM-categorized
    output). Returns one cluster per distinct ``cause``, sorted by frequency
    (count desc, then cause), each ``{cause, count, students, evidence}`` where
    ``count`` is the number of rows, ``students`` the distinct student count, and
    ``evidence`` up to ``max_evidence`` representative excerpts (first-seen, de-duped).
    """
    buckets: dict = defaultdict(lambda: {"count": 0, "students": set(), "evidence": []})
    for row in categorized or []:
        cause = (row.get("cause") or "").strip()
        if not cause:
            continue
        b = buckets[cause]
        b["count"] += 1
        sid = row.get("student_id")
        if sid is not None:
            b["students"].add(sid)
        ex = (row.get("excerpt") or "").strip()
        if ex and ex not in b["evidence"] and len(b["evidence"]) < max_evidence:
            b["evidence"].append(ex)

    clusters = [
        {"cause": cause, "count": b["count"], "students": len(b["students"]), "evidence": b["evidence"]}
        for cause, b in buckets.items()
    ]
    clusters.sort(key=lambda c: (-c["count"], c["cause"]))
    return clusters


def compose_gap_note(label: str, mastery: float, weak_prereqs: list, clusters: list,
                     target: float = GAP_TARGET, label_of: dict | None = None) -> dict:
    """Compose the gap note from the traced prerequisites and error clusters (pure).

    Returns ``{concept, mastery, target, below_target, headline, prereq_causes,
    error_clusters, summary}``. ``prereq_causes`` prettifies the traced concept ids
    via ``label_of``. ``headline`` names the single most likely cause; ``summary``
    is a one-line human sentence an instructor can read at a glance.
    """
    label_of = label_of or {}
    below = mastery < target
    prereq_causes = [
        {"label": label_of.get(w["concept_id"], w["concept_id"]),
         "mastery": w["mastery"], "depth": w["depth"]}
        for w in weak_prereqs
    ]
    top_cluster = clusters[0] if clusters else None

    if not below:
        headline = f"{label} is at or above the {round(target * 100)}% target."
    elif prereq_causes:
        names = ", ".join(c["label"] for c in prereq_causes[:2])
        headline = f"Likely rooted in a weak prerequisite: {names}."
    elif top_cluster:
        headline = f"Recurring error: {top_cluster['cause']} ({top_cluster['students']} students)."
    else:
        headline = f"{label} is below target, but no single cause stands out yet."

    parts = [f"{label}: {round(mastery * 100)}% mastered (target {round(target * 100)}%)."]
    if below and prereq_causes:
        parts.append(
            "Upstream gaps: " + "; ".join(
                f"{c['label']} ({round(c['mastery'] * 100)}%)" for c in prereq_causes[:3]) + ".")
    if below and top_cluster:
        parts.append(
            f"Most common reasoning error: {top_cluster['cause']} "
            f"({top_cluster['count']} occurrences across {top_cluster['students']} students).")
    summary = " ".join(parts)

    return {
        "concept": label,
        "mastery": round(float(mastery), 3),
        "target": target,
        "below_target": below,
        "headline": headline,
        "prereq_causes": prereq_causes,
        "error_clusters": clusters,
        "summary": summary,
    }


# ── id/label reconciliation (brief problems #1 and #2) ────────────────────────
# Graph edges name concepts by label; questions store an id when a concept has one.
# These wrappers canonicalize both to one key via concept_index AND restrict to real
# prerequisite edge types, so a course with ids still traces, and IS_A / CO_REQUIRED
# links are never named as a cause.
def _canon_relations(canonical, relations):
    def cx(v):
        return _canon(canonical, v) if v is not None else None
    return [{**r, "src": cx(r.get("src")), "dst": cx(r.get("dst"))} for r in (relations or [])]


def prereq_trace_reconciled(concept_id, concepts, relations, mastery_of,
                            target: float = GAP_TARGET, max_depth: int = 3,
                            edge_types: set | None = PREREQ_EDGE_TYPES) -> list:
    """`prereq_trace` reconciled across concept ids/labels and limited to prerequisite
    edge types by default (brief #1, #2)."""
    canonical, _ = concept_index(concepts)
    rels = _canon_relations(canonical, relations)
    mast = {_canon(canonical, k): v for k, v in (mastery_of or {}).items()}
    return prereq_trace(_canon(canonical, concept_id), rels, mast,
                        target=target, max_depth=max_depth, edge_types=edge_types)


def upstream_concepts_reconciled(scope_ids, concepts, relations, max_n: int = 2,
                                 max_depth: int = 3,
                                 edge_types: set | None = PREREQ_EDGE_TYPES) -> list:
    """`upstream_concepts` reconciled across ids/labels and limited to prerequisite
    edge types by default (brief #1, #2)."""
    canonical, _ = concept_index(concepts)
    rels = _canon_relations(canonical, relations)
    scope = [_canon(canonical, s) for s in (scope_ids or [])]
    return upstream_concepts(scope, rels, max_n=max_n, max_depth=max_depth, edge_types=edge_types)
