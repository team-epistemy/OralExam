"""Web-free aggregation for the anonymized class practice-performance dashboard.

Import-light (stdlib only), like emails.py / exam_questions.py, so the percentage
math is unit-testable without a database. The HTTP query fetches the rows and the
topic label map, then delegates here.
"""
from __future__ import annotations
import json
from collections import defaultdict

from backend.constants import compute_eds

# (key, label, description, EDS-component field). The aspect→component mapping:
# Recall=Concepts, Application=Causal Links. Surfaced in the UI so the
# correctness-only EDS rubric is transparent. (Novel Insight/gen was retired.)
ASPECTS = [
    ("recall", "Recall", "Named and defined the right concepts", "node_score"),
    ("application", "Application", "Connected and applied concepts (incl. case scenarios)", "edge_score"),
]

# A topic needs at least this many student responses before its % is trustworthy;
# below it the UI shows "not enough evidence" instead of a misleading number.
MIN_EVIDENCE = 3


def mastery_band(score: float) -> str:
    """Map a 0..1 mastery figure to a class heat-map band.
    well_understood (>=0.7) · developing (0.4-0.69) · needs_revision (<0.4)."""
    if score >= 0.7:
        return "well_understood"
    if score >= 0.4:
        return "developing"
    return "needs_revision"


def _summary_text(strong_labels, weak_labels) -> str:
    """A short written summary of a student against the concept graph (P-P-3.1)."""
    if strong_labels and weak_labels:
        return f"Strong on {', '.join(strong_labels)}; needs work on {', '.join(weak_labels)}."
    if strong_labels:
        return f"Strong on {', '.join(strong_labels)}."
    if weak_labels:
        return f"Needs work on {', '.join(weak_labels)}."
    return "Not enough evidence yet."


def per_student_view(rows, label_of=None, bar: float = 0.5, strong_bar: float = 0.7,
                     weak_bar: float = 0.4, max_each: int = 2) -> list:
    """Per-student rows for the instructor's per-student view (P-P-3.1).

    Unlike aggregate_performance (anonymized class view), this intentionally emits
    one entry per student: overall mastery, a heat-map band, and a short written
    summary naming their strongest and weakest concepts (from the concept graph).
    Ordered LOWEST mastery first, so the students who need attention are on top.
    rows: (student_id, concept_ids, eds_components) — same shape as the class view.
    """
    label_of = label_of or {}
    per_topic = defaultdict(lambda: defaultdict(list))
    per_overall = defaultdict(list)
    for student_id, concept_ids, comp in rows:
        if not isinstance(comp, dict):
            continue
        node = float(comp.get("node_score") or 0)
        edge = float(comp.get("edge_score") or 0)
        eds = compute_eds(node, edge)
        per_overall[student_id].append(eds)
        topics = concept_ids if isinstance(concept_ids, list) else (json.loads(concept_ids) if concept_ids else [])
        for t in topics:
            per_topic[student_id][str(t)].append(eds)

    def avg(xs):
        return sum(xs) / len(xs) if xs else 0.0

    out = []
    for sid, eds_list in per_overall.items():
        overall = avg(eds_list)
        topic_avg = {t: avg(v) for t, v in per_topic[sid].items()}
        strong = sorted((t for t, a in topic_avg.items() if a >= strong_bar),
                        key=lambda t: (-topic_avg[t], str(t)))[:max_each]
        weak = sorted((t for t, a in topic_avg.items() if a < weak_bar),
                      key=lambda t: (topic_avg[t], str(t)))[:max_each]
        strong_l = [label_of.get(t, t) for t in strong]
        weak_l = [label_of.get(t, t) for t in weak]
        out.append({
            "student_id": sid,
            "mastery": round(overall, 3),
            "band": mastery_band(overall),
            "strong": strong_l,
            "weak": weak_l,
            "summary": _summary_text(strong_l, weak_l),
        })
    # Lowest mastery first (P-P-3.1): the students who need attention lead.
    out.sort(key=lambda x: (x["mastery"], x["student_id"]))
    return out


def drill_subtopics(rows, label_of=None, bar: float = 0.5, min_evidence: int = MIN_EVIDENCE) -> list:
    """Sub-topic class mastery, tracked across modules (P-P-1.4).

    The drill-down behind a clicked topic: per sub-topic (concept), the class
    mastery now AND a per-module series so the trend across modules is visible.
    rows: (student_id, concept_ids, eds_components, module) — module is any
    orderable module key (e.g. "TVM", 1, or a date). Weakest sub-topic first.
    """
    label_of = label_of or {}
    # per_concept[concept][module][student] -> [eds...]
    per = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    modules = set()
    for student_id, concept_ids, comp, module in rows:
        if not isinstance(comp, dict):
            continue
        modules.add(module)
        node = float(comp.get("node_score") or 0)
        edge = float(comp.get("edge_score") or 0)
        eds = compute_eds(node, edge)
        topics = concept_ids if isinstance(concept_ids, list) else (json.loads(concept_ids) if concept_ids else [])
        for t in topics:
            per[str(t)][module][student_id].append(eds)

    def avg(xs):
        return sum(xs) / len(xs) if xs else 0.0

    def mastery(by_student):
        scores = [avg(v) for v in by_student.values() if v]
        n = len(scores)
        mastered = sum(1 for s in scores if s >= bar)
        return (round(mastered / n, 3) if n else 0.0, round(avg(scores), 3), n)

    out = []
    for concept, by_module in per.items():
        series = []
        for m in sorted(by_module.keys(), key=lambda x: (x is None, x)):
            pct, avg_m, n = mastery(by_module[m])
            series.append({"module": m, "pct_mastered": pct, "avg_mastered": avg_m,
                           "n_students": n, "low_evidence": n < min_evidence})
        all_students = defaultdict(list)
        for m in by_module.values():
            for s, v in m.items():
                all_students[s].extend(v)
        overall_pct, overall_avg, overall_n = mastery(all_students)
        out.append({
            "label": label_of.get(concept, concept),
            "pct_mastered": overall_pct,
            "avg_mastered": overall_avg,
            "n_attempted": overall_n,
            "band": mastery_band(overall_pct),
            "low_evidence": overall_n < min_evidence,
            "by_module": series,   # cross-module trend for this sub-topic
        })
    out.sort(key=lambda x: (x["pct_mastered"], x["label"]))  # weakest sub-topic first
    return out


def session_summary(turns, label_of=None, bar: float = 0.5, strong_bar: float = 0.7,
                    weak_bar: float = 0.4, max_each: int = 2) -> dict:
    """Band + concept-graph summary for ONE session's turns (P-P-3.1 roster row).

    turns: iterable of (concept_ids, eds_components). Returns {mastery, band, strong,
    weak, summary}. Thin wrapper over per_student_view so the logic stays in one place.
    """
    rows = [("_", cids, comp) for cids, comp in turns]
    view = per_student_view(rows, label_of, bar, strong_bar, weak_bar, max_each)
    if not view:
        return {"mastery": 0.0, "band": mastery_band(0.0), "strong": [], "weak": [],
                "summary": _summary_text([], [])}
    v = view[0]
    return {"mastery": v["mastery"], "band": v["band"], "strong": v["strong"],
            "weak": v["weak"], "summary": v["summary"]}


def aggregate_performance(rows, label_of=None, bar: float = 0.5, min_evidence: int = MIN_EVIDENCE,
                          gap_target: float = 0.6, even_threshold: float = 0.15,
                          min_participants: int = 25) -> dict:
    """Aggregate practice-session answers into anonymized class figures.

    rows: iterable of ``(student_id, concept_ids, eds_components)`` — one per
    answered turn. concept_ids may be a list or a JSON string. Returns per-aspect
    (% of students at/above ``bar`` and class average) and per-topic stats. No
    per-student data appears in the output — only aggregate counts.

    Each topic reports BOTH signals so coverage isn't mistaken for mastery:
      - NAMED:    student recalled the topic's concepts (node_score >= bar).
      - MASTERED: student demonstrated it on the full EDS rubric
                  (compute_eds(node, edge) >= bar) — the same number as the
                  headline score. ``pct_students``/``avg_score`` stay = NAMED for
                  back-compat; ``pct_mastered``/``avg_mastered`` are the new,
                  stricter figures the UI leads with.
    """
    label_of = label_of or {}
    per_aspect = defaultdict(lambda: {k: [] for k, *_ in ASPECTS})
    per_topic = defaultdict(lambda: defaultdict(list))          # node_score (named)
    per_topic_eds = defaultdict(lambda: defaultdict(list))      # full EDS (mastered)
    for student_id, concept_ids, comp in rows:
        if not isinstance(comp, dict):
            continue
        node = float(comp.get("node_score") or 0)
        edge = float(comp.get("edge_score") or 0)
        eds = compute_eds(node, edge)
        for key, _label, _desc, field in ASPECTS:
            per_aspect[student_id][key].append(float(comp.get(field) or 0))
        topics = concept_ids if isinstance(concept_ids, list) else (json.loads(concept_ids) if concept_ids else [])
        for t in topics:
            per_topic[student_id][str(t)].append(node)
            per_topic_eds[student_id][str(t)].append(eds)

    students = list(per_aspect.keys())
    n = len(students)

    def avg(xs):
        return sum(xs) / len(xs) if xs else 0.0

    aspects = []
    for key, label, desc, _field in ASPECTS:
        per_student = [avg(per_aspect[s][key]) for s in students]
        pct = (sum(1 for a in per_student if a >= bar) / n) if n else 0.0
        aspects.append({"key": key, "label": label, "description": desc,
                        "pct_students": round(pct, 3), "avg_score": round(avg(per_student), 3)})

    all_topics = set()
    for s in students:
        all_topics.update(per_topic[s].keys())
    topics = []
    for t in all_topics:
        named_scores, named_demoed = [], 0
        mastered_scores, mastered_demoed = [], 0
        for s in students:
            ns = per_topic[s].get(t)
            if ns:
                a = avg(ns)
                named_scores.append(a)
                if a >= bar:
                    named_demoed += 1
            es = per_topic_eds[s].get(t)
            if es:
                m = avg(es)
                mastered_scores.append(m)
                if m >= bar:
                    mastered_demoed += 1
        topics.append({
            "concept_id": t,                 # raw id, for flagging / drill (P-P-4.1)
            "label": label_of.get(t, t),
            # back-compat: pct_students / avg_score == NAMED (concept recall)
            "pct_students": round((named_demoed / n), 3) if n else 0.0,
            "avg_score": round(avg(named_scores), 3),
            "pct_named": round((named_demoed / n), 3) if n else 0.0,
            "avg_named": round(avg(named_scores), 3),
            # new, stricter: MASTERED (full EDS rubric)
            "pct_mastered": round((mastered_demoed / n), 3) if n else 0.0,
            "avg_mastered": round(avg(mastered_scores), 3),
            "n_attempted": len(named_scores),
            # Heat-map band (by mastered %) + evidence guard. The UI colors the
            # topic by `band` and shows "not enough evidence" when low_evidence.
            "band": mastery_band((mastered_demoed / n) if n else 0.0),
            "low_evidence": len(named_scores) < min_evidence,
        })
    # Order by mastery (the figure the UI leads with), then name.
    topics.sort(key=lambda x: (-x["pct_mastered"], x["label"]))

    # ── Gap ranking + class-even guard (P-P-1.1, P-P-1.2) ───────────────────
    # Only topics with enough evidence count toward a differential gap ranking.
    eligible = [t for t in topics if not t["low_evidence"]]
    spread = (max(t["pct_mastered"] for t in eligible)
              - min(t["pct_mastered"] for t in eligible)) if eligible else 0.0
    # The class is "even" when there is no meaningful spread between topics — report
    # that instead of inventing a ranking from noise (P-P-1.2).
    class_even = len(eligible) >= 2 and spread < even_threshold
    # Weakest-first topics below the mastery target, capped at the top three
    # (P-P-1.1). Suppressed when the class is even, so we never show a false ranking.
    if class_even:
        gaps = []
    else:
        below = sorted((t for t in eligible if t["pct_mastered"] < gap_target),
                       key=lambda x: (x["pct_mastered"], x["label"]))
        gaps = below[:3]

    return {
        "practice_takers": n,
        "bar": bar,
        "gap_target": gap_target,
        "aspects": aspects,
        "topics": topics,
        # top-three weakest topics below target (P-P-1.1); empty when class is even
        "gaps": gaps,
        # true = no meaningful spread; UI says "the class is even" (P-P-1.2)
        "class_even": class_even,
        "spread": round(spread, 3),
        # participation / representativeness guard (P-P-5.2)
        "min_participants": min_participants,
        "representative": n >= min_participants,
    }


def participation_metrics(rows) -> dict:
    """Participation instrumentation for a course (T-I-1.1). Pure, web-free.

    ``rows``: one entry per non-preview exam_session, each a dict with
    ``assignment_id``, ``assignment_title``, ``created_at`` (the check's creation
    time, for ordering), ``student_id`` (the student's email) and ``status``.

    Separates, per check (assignment):
      - ``starters``   — distinct students with >= 1 session on the check,
      - ``completers`` — distinct students with a completed session,
      - ``repeat``     — distinct students who started the check >= 2 times
                         (multiple sessions on the same check),
      - ``completion_rate`` — completers / starters (0.0 when no starters).

    And across checks (``totals``, the over-time view):
      - ``unique_students``    — distinct students active anywhere in the course,
      - ``returning_students`` — distinct students active in >= 2 distinct checks.

    ``checks`` is ordered by ``created_at`` (then title, then id) so the trend
    reads top-to-bottom; the planner stays deterministic for identical input.
    """
    by_asg: dict = {}
    meta: dict = {}
    student_checks: dict = {}          # student -> set(assignment_id) for returning
    for r in rows:
        aid = str(r["assignment_id"])
        sid = (r.get("student_id") or "").strip().lower()
        if not sid:
            continue
        slot = by_asg.setdefault(aid, {"counts": {}, "completed": set()})
        slot["counts"][sid] = slot["counts"].get(sid, 0) + 1
        if r.get("status") == "completed":
            slot["completed"].add(sid)
        meta.setdefault(aid, {"title": r.get("assignment_title") or "", "created_at": r.get("created_at")})
        student_checks.setdefault(sid, set()).add(aid)

    def _key(aid):
        m = meta.get(aid, {})
        return (m.get("created_at") is None, m.get("created_at"), m.get("title") or "", aid)

    checks = []
    for aid in sorted(by_asg, key=_key):
        counts = by_asg[aid]["counts"]
        starters = set(counts)
        completers = by_asg[aid]["completed"]
        repeat = {s for s, c in counts.items() if c >= 2}
        n = len(starters)
        checks.append({
            "assignment_id": aid,
            "assignment_title": meta.get(aid, {}).get("title") or "",
            "starters": n,
            "completers": len(completers),
            "repeat": len(repeat),
            "completion_rate": round(len(completers) / n, 3) if n else 0.0,
        })

    unique_students = len(student_checks)
    returning = sum(1 for aids in student_checks.values() if len(aids) >= 2)
    return {
        "checks": checks,
        "totals": {
            "checks": len(checks),
            "unique_students": unique_students,
            "returning_students": returning,
        },
    }
