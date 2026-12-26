"""Seed the four test classes for the causal-branches view (brief "Done when").

Creates, in a dedicated seed org, four courses whose first-attempt EDS is planted
so the view shows the expected result on screen:

  A · planted cause  (200) — weak on "Regression basics" strongly predicts weak on
                             "Climate adaptation", independent of other topics
                             -> thick link + "Review first" badge on Regression basics
  B · ability only   (200) — one latent ability drives weakness on every topic
                             -> no badge (controlled away -> no_clear_link)
  C · decoy          (200) — real upstream Z drives the gap; decoy X is independent
                             -> review_first points to Z, not X
  D · small          (30)  — same plant as A but < 60 students
                             -> all dotted, no badge (not_enough_data)

No LLM, no enrollment rows needed (the analysis reads exam_session/evaluation
directly). Deterministic (fixed RNG) and idempotent (wipes its seed courses first).
Run it yourself against a database you can reach:

    PYTHONPATH=. python -m backend.app.seed_causal_branches

It writes to whatever DB `load_settings()` points at — intended for dev.
"""
from __future__ import annotations

import json
import random
import uuid
from datetime import date, datetime, timedelta, timezone

from backend.config import load_settings
from backend.constants import compute_eds

SEED_ORG_NAME = "seed-causal-branches"
CREATED_BY = "seed@epistemy.ai"
WEAK, STRONG = 0.45, 0.82          # clear sides of the 0.6 weak bar
EDGE = "PREREQUISITE_FOR"


def _bucket(v: float) -> str:
    return "deep" if v >= 0.8 else "balanced" if v >= 0.6 else "recall"


# ── class specifications ──────────────────────────────────────────────────────
# Each concept: (id, label, week). Graph relations use LABELS (as real graphs do);
# questions store the ID — exercising concept_index reconciliation end to end.
def _concepts(items):
    return [{"id": i, "label": l, "week": w} for i, l, w in items]


def spec_planted(seed):
    C = _concepts([
        ("found", "Foundations", 1), ("welfare", "Welfare analysis", 2),
        ("reg", "Regression basics", 3), ("subsidy", "Subsidy programs", 4),
        ("cause", "Causal evidence", 5), ("crop", "Crop yield response", 5),
        ("clim", "Climate adaptation", 9),
    ])
    rel = [("Foundations", "Regression basics"), ("Regression basics", "Climate adaptation"),
           ("Causal evidence", "Crop yield response"), ("Crop yield response", "Climate adaptation")]
    rng = random.Random(seed)

    def gen():
        weak_reg = rng.random() < 0.5
        eds = {"reg": WEAK if weak_reg else STRONG}
        clim_weak = (rng.random() < 0.85) if weak_reg else (rng.random() < 0.15)
        eds["clim"] = WEAK if clim_weak else STRONG
        for cid in ("found", "welfare", "subsidy", "cause", "crop"):
            eds[cid] = round(rng.uniform(0.6, 0.95), 3)   # strong, independent of reg
        return eds
    return C, rel, gen


def spec_ability(seed):
    C = _concepts([
        ("found", "Foundations", 1), ("welfare", "Welfare analysis", 2),
        ("reg", "Regression basics", 3), ("cause", "Causal evidence", 5),
        ("crop", "Crop yield response", 5), ("clim", "Climate adaptation", 9),
    ])
    rel = [("Foundations", "Regression basics"), ("Regression basics", "Climate adaptation"),
           ("Causal evidence", "Crop yield response"), ("Crop yield response", "Climate adaptation")]
    rng = random.Random(seed)

    def gen():
        a = rng.uniform(0.3, 0.95)                         # one latent ability
        # Enough INDEPENDENT per-topic noise that, given ability, weakness on any two
        # topics is conditionally independent — so controlling for the other topics
        # (a good ability proxy) removes the apparent reg->clim link (no badge).
        return {c["id"]: round(min(1.0, max(0.0, a + rng.uniform(-0.28, 0.28))), 3) for c in C}
    return C, rel, gen


def spec_decoy(seed):
    C = _concepts([
        ("zreal", "Study design", 2), ("xdecoy", "Data cleaning", 2),
        ("mid", "Model fitting", 5), ("outcome", "Water quality outcomes", 8),
        ("extra", "Policy framing", 3),
    ])
    rel = [("Study design", "Water quality outcomes"), ("Data cleaning", "Water quality outcomes"),
           ("Model fitting", "Water quality outcomes")]
    rng = random.Random(seed)

    def gen():
        weak_z = rng.random() < 0.5
        eds = {"zreal": WEAK if weak_z else STRONG}
        out_weak = (rng.random() < 0.85) if weak_z else (rng.random() < 0.15)
        eds["outcome"] = WEAK if out_weak else STRONG
        eds["xdecoy"] = WEAK if rng.random() < 0.5 else STRONG   # independent of outcome
        for cid in ("mid", "extra"):
            eds[cid] = round(rng.uniform(0.6, 0.95), 3)
        return eds
    return C, rel, gen


CLASSES = [
    ("A-planted-cause", "Causal Branches A — planted cause", 200, spec_planted(1)),
    ("B-ability-only", "Causal Branches B — ability only", 200, spec_ability(2)),
    ("C-decoy", "Causal Branches C — decoy", 200, spec_decoy(3)),
    ("D-small", "Causal Branches D — small class", 30, spec_planted(4)),
]


# ── DB helpers ────────────────────────────────────────────────────────────────
def _ensure_org(cur) -> str:
    cur.execute("SELECT org_id FROM org WHERE org_name = %s", (SEED_ORG_NAME,))
    row = cur.fetchone()
    if row:
        return str(row[0])
    oid = str(uuid.uuid4())
    cur.execute("INSERT INTO org (org_id, org_name, title) VALUES (%s::uuid, %s, %s)",
                (oid, SEED_ORG_NAME, "Seed — causal branches"))
    return oid


def _wipe_course(cur, org_id: str, course_name: str) -> None:
    cur.execute("SELECT course_id FROM course WHERE org_id = %s::uuid AND course_name = %s",
                (org_id, course_name))
    row = cur.fetchone()
    if not row:
        return
    cid = str(row[0])
    stmts = [
        ("DELETE FROM question_eds_aggregate WHERE session_id IN "
         "(SELECT session_id FROM exam_session WHERE course_id=%s::uuid)", (cid,)),
        ("DELETE FROM evaluation WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM session_turn WHERE session_id IN "
         "(SELECT session_id FROM exam_session WHERE course_id=%s::uuid)", (cid,)),
        ("DELETE FROM exam_session WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM question_set_membership WHERE question_set_id IN "
         "(SELECT question_set_id FROM question_set WHERE course_id=%s::uuid)", (cid,)),
        ("DELETE FROM assignment WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM question WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM question_set WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM graph_version WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM class_session WHERE course_id = %s::uuid", (cid,)),
        ("DELETE FROM course WHERE course_id = %s::uuid", (cid,)),
    ]
    for sql, params in stmts:
        try:
            cur.execute(sql, params)
        except Exception:
            pass   # table may not exist in every env; keep wiping the rest


def _seed_class(cur, org_id: str, course_name: str, n_students: int, spec) -> dict:
    concepts, rel_labels, gen = spec
    now = datetime.now(timezone.utc)
    cid = str(uuid.uuid4())
    cur.execute(
        "INSERT INTO course (course_id, org_id, course_name, title, created_by) "
        "VALUES (%s::uuid, %s::uuid, %s, %s, %s)",
        (cid, org_id, course_name, course_name, CREATED_BY))

    # Active concept graph (JSON lives in s3_key). Relations use labels.
    snapshot = {
        "concepts": [{"id": c["id"], "label": c["label"]} for c in concepts],
        "relations": [{"src": s, "dst": d, "edge_type": EDGE} for s, d in rel_labels],
    }
    cur.execute(
        "INSERT INTO graph_version (version_id, org_id, course_id, graph_version, node_count, "
        "edge_count, validation_score, is_active, s3_key) "
        "VALUES (%s::uuid, %s::uuid, %s::uuid, 1, %s, %s, %s, true, %s)",
        (str(uuid.uuid4()), org_id, cid, len(concepts), len(rel_labels), 0.8, json.dumps(snapshot)))

    # One class session per week; in_scope_concepts carries the week's concept ids.
    weeks: dict = {}
    for c in concepts:
        weeks.setdefault(c["week"], []).append(c["id"])
    base = date(2026, 1, 5)
    for wk, ids in sorted(weeks.items()):
        cur.execute(
            "INSERT INTO class_session (session_id, course_id, org_id, session_date, "
            "in_scope_concepts) VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s::jsonb)",
            (str(uuid.uuid4()), cid, org_id, base + timedelta(days=7 * (wk - 1)), json.dumps(ids)))

    # One question per concept, in one question set / assignment.
    qsid = str(uuid.uuid4())
    cur.execute("INSERT INTO question_set (question_set_id, course_id, org_id, title, created_by) "
                "VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s)",
                (qsid, cid, org_id, f"{course_name} — set", CREATED_BY))
    q_by_concept: dict = {}
    for pos, c in enumerate(concepts):
        qid = str(uuid.uuid4())
        q_by_concept[c["id"]] = (qid, pos)
        cur.execute("INSERT INTO question (question_id, course_id, org_id, concept_ids, text, status) "
                    "VALUES (%s::uuid, %s::uuid, %s::uuid, %s::jsonb, %s, 'approved')",
                    (qid, cid, org_id, json.dumps([c["id"]]), f"Explain {c['label']}."))
        cur.execute("INSERT INTO question_set_membership (question_set_id, question_id, org_id, position) "
                    "VALUES (%s::uuid, %s::uuid, %s::uuid, %s)", (qsid, qid, org_id, pos))
    aid = str(uuid.uuid4())
    cur.execute(
        "INSERT INTO assignment (assignment_id, course_id, org_id, title, question_set_id, "
        "created_by, status, assignment_type) "
        "VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s::uuid, %s, 'active', 'practice')",
        (aid, cid, org_id, f"{course_name} — check", qsid, CREATED_BY))

    # Students: one completed, non-preview first-attempt session each.
    for i in range(n_students):
        sid = f"seed-{course_name[:4]}-{i:03d}"
        eds_by = gen()
        sess = str(uuid.uuid4())
        qids = [q_by_concept[c["id"]][0] for c in concepts]
        cur.execute(
            "INSERT INTO exam_session (session_id, assignment_id, student_id, org_id, course_id, "
            "status, current_turn_index, questions_delivered, concepts_covered, is_preview, "
            "started_at, completed_at) VALUES (%s::uuid, %s::uuid, %s, %s::uuid, %s::uuid, "
            "'completed', %s, %s::jsonb, '[]'::jsonb, false, %s, %s)",
            (sess, aid, sid, org_id, cid, len(concepts), json.dumps(qids),
             now - timedelta(minutes=15), now))
        for c in concepts:
            v = float(eds_by[c["id"]])
            eds = compute_eds(v, v)
            qid, pos = q_by_concept[c["id"]]
            tid = str(uuid.uuid4())
            cur.execute(
                "INSERT INTO session_turn (turn_id, session_id, org_id, turn_index, sub_turn_index, "
                "question_id, student_answer, answered_at) "
                "VALUES (%s::uuid, %s::uuid, %s::uuid, %s, 0, %s::uuid, %s, %s)",
                (tid, sess, org_id, pos, qid, "seed answer", now))
            cur.execute(
                "INSERT INTO evaluation (evaluation_id, turn_id, org_id, course_id, student_id, "
                "question_id, eds_score, eds_bucket, raw_llm_output, eds_components) "
                "VALUES (%s::uuid, %s::uuid, %s::uuid, %s::uuid, %s, %s::uuid, %s, %s, %s::jsonb, %s::jsonb)",
                (str(uuid.uuid4()), tid, org_id, cid, sid, qid, eds, _bucket(eds),
                 json.dumps({"seed": True}),
                 json.dumps({"node_score": v, "edge_score": v, "gen_score_norm": 0.0})))
    return {"course_name": course_name, "course_id": cid, "students": n_students}


def main() -> None:
    from backend.app import factory
    settings = load_settings()
    conn = factory.db_connection(settings)
    out = []
    with conn.cursor() as cur:
        org_id = _ensure_org(cur)
        cur.execute("SELECT set_config('app.org_id', %s, false)", (org_id,))
        for _key, name, n, spec in CLASSES:
            _wipe_course(cur, org_id, name)
            out.append(_seed_class(cur, org_id, name, n, spec))
    conn.commit()
    print(f"seeded org '{SEED_ORG_NAME}' (org_id {org_id}):")
    for c in out:
        print(f"  - {c['course_name']}  course_id={c['course_id']}  students={c['students']}")
    print("\nOpen each course's Performance tab (X-Org-Name: " + SEED_ORG_NAME + ").")


if __name__ == "__main__":
    main()
