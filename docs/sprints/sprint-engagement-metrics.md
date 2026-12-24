# Sprint — Product-pilot engagement metrics

**Goal.** A durable, pseudonymous engagement-telemetry layer for the pilot: one
typed event per meaningful user action, written best-effort from the client,
rolled up into funnels, retention, and completion by cohort — so we can answer
"are pilot students actually using it, and where do they drop off?"

**Origin.** Generalizes the anonymous demo telemetry built on PR #9
(`demo_event` + the fire-and-forget emitter + the org-scoped rollup/dashboard).
~80% of that is reused; this sprint adds authenticated, pseudonymous attribution
and a real-journey event taxonomy. PR #9 itself (GCP migration + CEFR speaking
exam) stays as-is and is scoped separately.

**Relationship to the OTel sprint (keep them distinct).**
- **OTel traces** (`sprint-otel-instrumentation.md`) → *operations*: latency,
  errors, "where did this request slow down." Sampled, short retention.
- **engagement_event** (this sprint) → *product*: funnels, retention, cohort
  rollups, queried over weeks. Durable, unsampled.
Do **not** derive product funnels from sampled traces — sampling + short
retention make them wrong for retention/funnel questions. Reuse the OT-05 event
*names* for consistency, but store them here.

---

## 0. Privacy posture (gates every task)

**Pseudonymous by construction.** No raw learner identity and no answer/transcript
text is ever stored.

- Attribution key is `subject_key = HMAC_SHA256(pepper, org_id || user_id)`,
  computed **server-side** at write time from the authenticated identity. The
  pepper lives in Secrets Manager; the key is non-reversible without it and is
  stable per user within an org (so repeat-use / retention is countable).
- The client emitter sends **zero identity** — the server derives `subject_key`
  from the request chokepoint (`x-user-id`). The payload carries only event type,
  an optional session id, `turn_index`, `value_ms`, and a capped `meta` blob.
- `course_id` / `assignment_id` are cohort dimensions, not PII, and may be stored
  directly.
- `meta` is capped server-side (4 KB); `event_type` is whitelisted; `turn_index`
  / `value_ms` are clamped. No free text beyond `{ua, lang, ref}` on `app.opened`.
- RLS-scoped per org, owner-run migration + explicit grant (never a lazy runtime
  CREATE TABLE).

---

## 1. Data model — `engagement_event`

Generalized from `demo_event` (PR #9). One row per event.

| Column | Notes |
|--------|-------|
| `event_id` UUID PK | `gen_random_uuid()` |
| `org_id` UUID | RLS tenant |
| `subject_key` TEXT NULL | HMAC pseudonym; NULL for anonymous demo events |
| `course_id` / `assignment_id` UUID NULL | cohort dimensions |
| `session_id` UUID NULL | exam/app session; NULL before `*.started` |
| `event_type` TEXT | whitelisted (see taxonomy) |
| `turn_index` INT NULL | set on turn-grain events |
| `value_ms` BIGINT NULL | durations (time-on-task, answer length) |
| `meta` JSONB NULL | `{ua, lang, ref}` on `app.opened`; capped |
| `created_at` TIMESTAMPTZ | default `NOW()` |

Indexes: `(org_id, event_type, created_at)` for rollups; `(org_id, subject_key, created_at)` for retention; `(session_id)` for per-session aggregates. RLS: `org_id = current_setting('app.org_id')::uuid`. Grant SELECT, INSERT to `epistemy_app`.

---

## 2. Event taxonomy (reuse OT-05 names)

`app.opened` · `exam.started` · `exam.turn_submitted` · `exam.clarify_requested` ·
`exam.completed` · `exam.abandoned` · `results.viewed` ·
`professor.review_opened` · `error`. Whitelisted server-side; unknown types are
ignored (never 4xx — telemetry must never surface an error to the user).

---

## 3. Tasks

| ID | Pri | Work | Acceptance |
|----|-----|------|-----------|
| **ENG-00** | P0 | `migration_0XX_engagement_event.sql` — generalize `demo_event` (add `subject_key`, `course_id`, `assignment_id`); owner-run + grant + RLS + indexes; idempotent. | Table applies via the owner migration; `epistemy_app` can INSERT/SELECT under RLS; re-run is a no-op. |
| **ENG-01** | P0 | `subject_key` helper — HMAC(pepper, org_id‖user_id); pepper resolved from Secrets Manager (config seam, dev fallback env). Unit-tested: stable per (org,user), differs across orgs, non-reversible. | Same (org,user) → same key across calls; different org → different key; pepper rotation documented. |
| **ENG-02** | P0 | Authenticated `POST /api/events` — resolves caller via the `x-user-id`/`x-role` chokepoint, computes `subject_key` server-side, validates/clamps, writes. Client sends no identity. Best-effort (never blocks). | An authed event lands with the right `subject_key`/cohort; a malformed event is ignored, not 4xx; no identity in the request body. |
| **ENG-03** | P0 | Client emitter `frontend/src/api/events.ts` — reuse the demo pattern: fire-and-forget `fetch({keepalive})` + `sendBeacon` for unload (`exam.abandoned`). Swallows all errors. | A telemetry failure never affects the exam; `abandoned` flushes on page hide. |
| **ENG-04** | P0 | Wire emit call-sites into the real journeys (login/app open, exam start/turn/complete/abandon, results view, professor review). | Each journey fires its event once, with cohort ids where known. |
| **ENG-05** | P1 | Rollup endpoint — extend the demo rollup: per-type counts + funnel (by distinct session) + **retention** (repeat `subject_key` by week) + **active-use** (DAU/WAU) + completion rate, grouped by `course_id`/`assignment_id`; `since=NNd` + cohort filters. Degrade to zero when empty. | Rollup returns funnel + retention + cohort breakdowns for a seeded dataset; empty org → zeroed, no error. |
| **ENG-06** | P1 | Admin/professor dashboard — extend `DemoMetrics.tsx` pattern into a pilot engagement view (funnel, retention curve, time-on-task, completion by cohort). | Dashboard renders the rollup; cohort + time-window filters work. |
| **ENG-07** | P1 | Keep the anonymous demo writer — the public `POST /api/demo/{token}/event` continues writing to the same table with `subject_key` NULL. | Demo and pilot events coexist in one table; demo rows stay anonymous. |
| **ENG-08** | P2 | Retention/archival policy + a documented `meta` schema per event; note pepper rotation + re-keying implications. | Written runbook; retention window set. |

**Committed scope:** ENG-00..ENG-04 (table + pseudonym + authed emit + wiring).
ENG-05/06/07 are the rollup + dashboard fast-follow; ENG-08 is policy.

**Sequencing:** ENG-00 → ENG-01 → ENG-02 → ENG-03 (parallel with 02) → ENG-04 →
ENG-05 → ENG-06; ENG-07 any time; ENG-08 before pilot launch.

**Test strategy:** unit tests for `subject_key` (stability/isolation/irreversibility);
an API test that an authed event lands pseudonymously with no identity in the body
and a malformed event is ignored; a rollup test over a seeded multi-session,
multi-week dataset asserting the funnel + retention numbers.

**Reuse checklist from PR #9** (lift, don't rewrite): `demo_event` schema + RLS +
grant pattern → ENG-00; `demo.ts` emitter (`keepalive` + `sendBeacon`) → ENG-03;
the rollup funnel SQL + `to_regclass` guard + degrade-to-zero → ENG-05;
`DemoMetrics.tsx` + nav wiring → ENG-06.
