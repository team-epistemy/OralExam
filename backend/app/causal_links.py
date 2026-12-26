"""Causal-branch analysis for the class performance dashboard.

Web-free and stdlib only, like performance.py and gap_notes.py, so it is
unit-testable without a database. It answers one question per prerequisite link:
among students with similar results elsewhere, how much more often are those weak
on the earlier topic also weak on the later one?

Class data can support "likely contributor". It cannot prove cause.
"""
from __future__ import annotations

import json
from collections import defaultdict
from math import ceil, sqrt

from backend.constants import compute_eds

PREREQ_EDGE_TYPES = {"PREREQUISITE_FOR", "ENABLES"}

# A student below this EDS on a topic is weak on it. performance.py uses 0.5. In simulated
# classes of 200 with two questions per topic, 0.6 finds 97% of planted links and 0.5 finds 83%.
STUDENT_BAR = 0.6
MIN_STUDENTS = 60    # below this, a link says nothing
CLAIM_STUDENTS = 120  # from here, "likely contributor" is allowed
MIN_SIDE = 10        # statistics and privacy: fewest students allowed on either side of a comparison
EFFECT_FLOOR = 0.05  # the low end of the 90% range must clear this
Z90 = 1.645

NOT_ENOUGH = "not_enough_data"
NO_LINK = "no_clear_link"
TOGETHER = "weak_together"
CONTRIBUTOR = "likely_contributor"
FLAGGED = {TOGETHER, CONTRIBUTOR}


# ── Inputs ──────────────────────────────────────────────────────────────────
def concept_index(concepts):
    """(canonical, label_of). Graph relations name concepts by label, while questions
    may store an id. Both spellings map to one canonical key: the id if there is one."""
    canonical, label_of = {}, {}
    for c in concepts or []:
        label = str(c.get("label") or "").strip()
        key = str(c.get("id") or c.get("node_id") or label)
        if not key:
            continue
        label_of[key] = label or key
        for alias in (key, label):
            if alias:
                canonical[alias] = key
                canonical.setdefault(alias.lower(), key)
    return canonical, label_of


def _canon(canonical, value):
    v = str(value)
    return canonical.get(v) or canonical.get(v.strip().lower()) or v


def prerequisite_links(relations, canonical, edge_types=PREREQ_EDGE_TYPES):
    """Unique (earlier, later) pairs. Only edge types that mean "comes before" count."""
    out, seen = [], set()
    for r in relations or []:
        kind = r.get("edge_type") or r.get("link_type")
        if kind not in edge_types or not r.get("src") or not r.get("dst"):
            continue
        pair = (_canon(canonical, r["src"]), _canon(canonical, r["dst"]))
        if pair[0] != pair[1] and pair not in seen:
            seen.add(pair)
            out.append(pair)
    return out


def student_scores(rows, canonical=None):
    """{student: {concept: mean EDS}} from (student_id, concept_ids, eds_components) rows.
    Pass first attempts only; retakes measure practice, not the original gap."""
    canonical = canonical or {}
    acc = defaultdict(lambda: defaultdict(list))
    for sid, concept_ids, comp in rows:
        if not isinstance(comp, dict):
            continue
        eds = compute_eds(float(comp.get("node_score") or 0), float(comp.get("edge_score") or 0))
        topics = concept_ids if isinstance(concept_ids, list) else (json.loads(concept_ids) if concept_ids else [])
        for t in {_canon(canonical, t) for t in topics}:
            acc[sid][t].append(eds)
    return {s: {t: sum(v) / len(v) for t, v in by.items()} for s, by in acc.items()}


# ── One link ────────────────────────────────────────────────────────────────
def _inverse3(m):
    (a, b, c), (d, e, f), (g, h, i) = m
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if abs(det) < 1e-9:
        return None
    return [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
            [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
            [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]]


def link_effect(prereq, larger, other, bar=STUDENT_BAR):
    """Effect of being weak on ``prereq`` on being weak on ``larger``, holding fixed the
    student's average on ``other`` topics. Least squares with HC1 robust errors."""
    n = len(prereq)
    a = [1.0 if x < bar else 0.0 for x in prereq]
    b = [1.0 if x < bar else 0.0 for x in larger]
    weak = int(sum(a))
    out = {"n": n, "weak_src": weak, "weak_dst": int(sum(b)),
           "weak_both": int(sum(x * y for x, y in zip(a, b))),
           "effect": None, "low": None, "held_back": 0.0, "label": NOT_ENOUGH}
    if n < MIN_STUDENTS or min(weak, n - weak) < MIN_SIDE:
        return out
    X = [(1.0, ai, float(oi)) for ai, oi in zip(a, other)]
    inv = _inverse3([[sum(r[i] * r[j] for r in X) for j in range(3)] for i in range(3)])
    if inv is None:   # everyone has the same average elsewhere: nothing to compare on
        return out
    xty = [sum(r[i] * y for r, y in zip(X, b)) for i in range(3)]
    coef = [sum(inv[i][j] * xty[j] for j in range(3)) for i in range(3)]
    # Variance of coef[1] = row1 · (X' diag(e²) X) · row1, times n/(n-3)
    var = sum(((inv[1][0] * r[0] + inv[1][1] * r[1] + inv[1][2] * r[2])
               * (y - sum(c * v for c, v in zip(coef, r)))) ** 2 for r, y in zip(X, b)) * n / (n - 3)
    effect, low = coef[1], coef[1] - Z90 * sqrt(var)
    out.update(effect=effect, low=low, held_back=max(0.0, effect) * weak)
    out["label"] = NO_LINK if low <= EFFECT_FLOOR else CONTRIBUTOR if n >= CLAIM_STUDENTS else TOGETHER
    return out


def _descendants(start, children):
    seen, stack = set(), [start]
    while stack:
        for c in children.get(stack.pop(), ()):
            if c not in seen and c != start:
                seen.add(c)
                stack.append(c)
    return seen


def analyse_links(scores, links):
    """One result per link. The comparison average leaves out every topic that builds on
    the earlier one, because adjusting for those would hide part of the effect."""
    children = defaultdict(list)
    for src, dst in links:
        children[src].append(dst)
    out = []
    for src, dst in links:
        skip = _descendants(src, children) | {src, dst}
        p, l, o = [], [], []
        for by in scores.values():
            rest = [v for t, v in by.items() if t not in skip]
            if src in by and dst in by and rest:
                p.append(by[src]); l.append(by[dst]); o.append(sum(rest) / len(rest))
        out.append({"src": src, "dst": dst, **link_effect(p, l, o)})
    return out


# ── What to review first ────────────────────────────────────────────────────
def review_first(topic, results):
    """Follow the strongest flagged link upstream until there is none. None = no clear
    link, so the advice is to review the topic itself. Cycle-safe."""
    best = {}
    for r in results:
        if r["label"] in FLAGGED and (r["dst"] not in best or r["held_back"] > best[r["dst"]]["held_back"]):
            best[r["dst"]] = r
    seen, at = {topic}, topic
    while at in best and best[at]["src"] not in seen:
        at = best[at]["src"]
        seen.add(at)
    return None if at == topic else at


def review_first_overall(results):
    """The topic holding back the most student results across everything it feeds."""
    total = defaultdict(float)
    for r in results:
        if r["label"] in FLAGGED:
            total[r["src"]] += r["held_back"]
    return min(total, key=lambda t: (-total[t], t)) if total else None


# ── Course index ────────────────────────────────────────────────────────────
def group_weeks(n_weeks, size=5):
    """Blocks of at most ``size`` consecutive weeks, as even as possible.
    13 -> [(1, 5), (6, 9), (10, 13)]; 8 -> [(1, 4), (5, 8)]."""
    if n_weeks <= 0:
        return []
    k = ceil(n_weeks / size)
    base, extra = divmod(n_weeks, k)
    out, start = [], 1
    for i in range(k):
        end = start + base + (1 if i < extra else 0) - 1
        out.append((start, end))
        start = end + 1
    return out


# ── Payload ─────────────────────────────────────────────────────────────────
def build_branches(rows, concepts, relations, week_of=None, n_weeks=0,
                   target=0.6, min_evidence=3, min_participants=25):
    """Anonymized payload for the causal-branches view.

    ``week_of``: {concept id or label: 1-based week}. ``pct_mastered`` here is out of the
    students who ATTEMPTED the topic. aggregate_performance divides by all test takers,
    which makes a topic few students were asked about look weak.
    """
    canonical, label_of = concept_index(concepts)
    scores = student_scores(rows, canonical)
    links = prerequisite_links(relations, canonical)
    results = analyse_links(scores, links)
    weeks = {_canon(canonical, k): v for k, v in (week_of or {}).items()}

    by_topic = defaultdict(list)
    for by in scores.values():
        for t, v in by.items():
            by_topic[t].append(v)

    topics = []
    for t, vals in by_topic.items():
        pct = sum(1 for v in vals if v >= STUDENT_BAR) / len(vals)
        low = len(vals) < min_evidence
        weak = not low and pct < target
        topics.append({"concept_id": t, "label": label_of.get(t, t), "week": weeks.get(t),
                       "pct_mastered": round(pct, 3), "n_attempted": len(vals),
                       "low_evidence": low, "weak": weak,
                       "review_first": review_first(t, results) if weak else None})
    topics.sort(key=lambda x: (x["week"] is None, x["week"] or 0, x["label"]))

    tested = set(by_topic)
    out_links = []
    for r in results:
        if r["src"] not in tested or r["dst"] not in tested:
            continue
        hide = r["label"] == NOT_ENOUGH   # small groups: send the label, never the counts
        out_links.append({
            "src": r["src"], "dst": r["dst"], "label": r["label"],
            **{k: (None if hide else r[k]) for k in ("n", "weak_src", "weak_dst", "weak_both")},
            "effect": None if hide else round(r["effect"], 3),
            "low": None if hide else round(r["low"], 3),
            "held_back": None if hide else round(r["held_back"]),
        })
    n = len(scores)
    return {"participants": n, "representative": n >= min_participants, "min_participants": min_participants,
            "target": target, "n_weeks": n_weeks,
            "groups": [{"from": a, "to": b} for a, b in group_weeks(n_weeks)],
            "topics": topics, "links": out_links,
            "review_first_overall": review_first_overall(results)}


def weeks_from_sessions(sessions):
    """Map concepts to 1-based week numbers from class sessions (brief Phase-1 step 5).

    ``sessions``: iterable of ``{session_date, created_at, in_scope_concepts}`` (the
    raw column shapes; ``session_date`` may be None). Ordered by (session_date,
    created_at) with undated sessions last; sessions in the same ISO calendar week
    share a number. A concept belongs to the FIRST week whose ``in_scope_concepts``
    lists it. Returns ``(week_of, n_weeks)``.
    """
    def _key(s):
        d = s.get("session_date")
        return (0, d, s.get("created_at")) if d is not None else (1, s.get("created_at"))
    ordered = sorted(sessions or [], key=_key)

    week_of, n_weeks, prev = {}, 0, object()
    for s in ordered:
        d = s.get("session_date")
        cal = d.isocalendar()[:2] if d is not None else ("undated", id(s))
        if cal != prev:
            n_weeks += 1
            prev = cal
        for c in (s.get("in_scope_concepts") or []):
            week_of.setdefault(str(c), n_weeks)
    return week_of, n_weeks
