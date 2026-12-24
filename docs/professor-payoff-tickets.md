# Professor: payoff (Abhi) — build tickets

Status of the 8 changes from the UGBA 103 pilot PRD (ordered by cost). Items 1–5 have
tested backend logic in `backend/app/performance.py` (`tests/test_performance.py`,
16 passing). Items 6–8 are scoped below rather than half-built.

## Done — backend logic + unit tests
| Item | What | Where | Remaining |
|---|---|---|---|
| P-P-1.2 | Class-even guard (`class_even`, no false ranking) | `aggregate_performance` → auto-exposed via the class-view endpoint (`http_app.py:3001`) | Frontend: show "class is even" when `class_even` |
| P-P-5.2 | Participation floor + `representative` flag | same | Frontend: show participation rate + "not representative" warning below `min_participants` |
| P-P-1.1 | Top-3 gap cap (`gaps`) | same | Frontend: render `gaps` instead of the full weak-topic list |
| P-P-3.1 | Per-student view: band + concept-graph summary, lowest-first | `per_student_view()` (tested) | Endpoint wiring (feed it the per-student rows) + GradeView display |
| P-P-1.4 | Sub-topic drill, mastery tracked across modules | `drill_subtopics()` (tested) | New endpoint behind the class-view topic click (rows tagged by module) + drill UI |

---

## Item 6 — P-P-4.1 · Flag a topic to revisit  (cost: M; blocked by GSI feature for full pass)
**Requirement:** flag a topic; it saves and appears on the GSI view for the next Friday section.
- **DB:** migration — `topic_flag(flag_id, org_id, course_id, assignment_id, concept_id, section_id NULL, flagged_by, note, created_at, resolved_at)`. Owner-run migration + grant to `epistemy_app` (per the lazy-CREATE pitfall).
- **Backend:** `POST /api/courses/{course_id}/flags` (create), `GET …/flags` (list, filterable by section). Route consts in `routes.py`.
- **Frontend:** "Flag to revisit" control in `CourseDetail` PerformanceTab; list in the instructor view.
- **Tests:** flag CRUD round-trip; flag scoped to course/org (RLS).
- **Dependency:** the pass condition's "appears on the **GSI view**" needs the GSI role + section model (not built). Ship the flag + **instructor** surfacing now; the GSI-view surfacing rides on the GSI epic.

## Item 7 — P-P-4.2 · Deadline email to instructors  (cost: L–XL; net-new infra)
**Requirement:** when a check reaches its deadline, instructors get an email within 1h (completion, average, weakest topic).
- **Infra (the bulk):** no send path exists today (`emails.py` only parses). Add AWS **SES** (verified sender/domain, bounce/complaint handling) + a **deadline-triggered scheduler** (EventBridge rule → worker, or a polling job) with **idempotency** (don't double-send). Deploy + IAM.
- **Backend:** `assignment.deadline_at` field (migration); a pure `build_deadline_digest(agg)` → subject/body (unit-testable now); a sender in `emails.py`.
- **Tests:** unit-test `build_deadline_digest` (uses `aggregate_performance` output: completion, average, weakest = `gaps[0]`); idempotency guard.
- **Leverage:** this subsystem also unblocks reminders (S-C-3.3) and the flag notifications — build once.
- **Cannot reach "green" in-session:** needs SES setup + a deploy; land the pure digest builder + schema first, wire infra in a deploy PR.

> **Status update (shipped):**
> - **P-P-4.1** — flag CRUD + instructor surfacing shipped (`migration_032`, `topic_flag`,
>   `POST/GET …/flags`, Flag control + list in PerformanceTab). GSI-view surfacing still rides the GSI epic.
> - **P-P-4.2** — pure `build_deadline_digest` + `should_send_deadline_digest` + `migration_033`
>   (`deadline_at`/`deadline_notified_at`) + live **preview** endpoint & GradeView modal shipped.
>   Remaining for green: SES send path + deadline scheduler (deploy PR).
> - **P-P-2.1** — deterministic core shipped: `prereq_trace` + `cluster_errors` + `compose_gap_note`
>   (`gap_notes.py`, 10 tests), `GET …/topics/{concept_id}/gap-note` with a guarded LLM categorizer
>   (degrades to the prereq trace), and the GapNotePanel in PerformanceTab. Remaining: an **eval set**
>   for the LLM error-categorization quality (not a unit assertion).

## Item 8 — P-P-2.1 · Gap notes with cause + evidence  (cost: L, highest; analysis feature)
**Requirement:** for a sub-topic below the 60% target, a gap note names the likely cause, traced through prerequisites and repeated reasoning errors, with counts and transcript excerpts.
- **Backend:** new analysis over the cohort's transcripts for a weak sub-topic:
  1. **Prereq trace** — walk the concept-graph prerequisite edges to find weak upstream concepts (data exists).
  2. **Error clustering** — group recurring reasoning errors across student transcripts (LLM-assisted categorization) with **counts**.
  3. **Evidence** — attach representative transcript excerpts per cluster.
  4. Compose the note.
- **Endpoint:** `GET …/topics/{concept_id}/gap-note`.
- **Tests:** unit-test the prereq-trace (pure graph walk) and the counts/aggregation; the LLM categorization needs an **eval set**, not a unit assertion.
- **Why last:** novel analysis with an open quality bar, and it feeds the adoption-critical insight gate (P-P-2.2) — needs a design + eval cycle, not a one-pass build.
