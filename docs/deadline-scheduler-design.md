# Deadline scheduler — design (Sprint 3, ticket #8)

One scheduler unblocks three yellow items at once:

- **P-P-4.2** — instructor deadline digest (completion / average / weakest topic)
- **S-C-3.2** — auto-submit a student's saved answers at the deadline
- **S-C-3.3** — reminders 24h and 2h before the deadline

## What already exists

| Piece | Where | Status |
|---|---|---|
| `assignment.deadline_at`, `deadline_notified_at` | `migration_031` | applied (dev) |
| Digest content builder `build_deadline_digest(agg)` | `emails.py` | shipped + tested |
| Idempotency rule `should_send_deadline_digest()` | `emails.py` | shipped + tested |
| **Planner** `plan_deadline_actions(now, …)` | `scheduler.py` | **shipped + tested** |
| **Reminder ledger** `scheduled_notice` | `migration_032` | **shipped (migrate-registered)** |
| **Email send adapter** `send_email()` (Resend) | `email_send.py` | **shipped + tested** (no-op until key provisioned) |
| Email/scheduler config (`email_*`, `scheduler_secret`) | `config.py` | **shipped** |
| Async worker pattern (SQS consumer) | `main.py worker`, `factory.build_worker` | exists (ingest/eval/questions) |
| **Decisions made** | — | provider-API adapter (Resend) · GCP Cloud Scheduler trigger |

## Remaining: the tick endpoint (apply loop) + Phase C

`POST /internal/scheduler/tick` (shared-secret) iterates orgs (the `org` table is
not RLS-scoped), and per org reads due assignments + active sessions + the ledger,
calls the planner, and applies. Not built yet, and **gated on a real dependency**:
no assignment has a `deadline_at` today — the "set deadline window" UI is **P-S-4.1**
(a separate yellow item, not in Sprints 1–3), so the tick is a strict no-op until
deadlines can be set. Instructor-digest recipients also need professor-email
resolution for the course. Build the tick behind the (manually callable) endpoint,
verify with a seeded near-deadline assignment, then Phase C provisions the Resend
key (AWS SM + GCP SM) + the Cloud Scheduler job.

## Architecture

```
  trigger (every ~5 min)
      │   Cloud Scheduler (GCP)  ·  EventBridge Scheduler (AWS)
      ▼
  POST /internal/scheduler/tick        ← shared-secret header; idempotent; no user auth
      │
      ▼
  tick handler (IO shell)
      ├─ read: assignments with a deadline (+ notified_at, enrolled recipients)
      ├─ read: active (open) sessions for those assignments
      ├─ read: reminder ledger (scheduled_notice)
      ▼
  plan_deadline_actions(now, assignments, active_sessions, reminders_sent)   ← PURE (done)
      ▼  {digests, auto_submits, reminders}
  apply:
      ├─ digests     → build_deadline_digest → send_email → set deadline_notified_at
      ├─ auto_submits→ mark session 'completed' (reuse the complete path)
      └─ reminders   → send_email → INSERT scheduled_notice (assignment,recipient,offset)
```

The decision of **what** to do is pure and unit-tested (`plan_deadline_actions`).
The shell only does IO: read snapshot → call planner → perform the actions. Every
action is idempotent, so re-running a tick (retries, overlapping fires) is safe:
digests gate on `deadline_notified_at`, auto-submit on `status='active'`, reminders
on the `scheduled_notice` ledger.

## Data model — one new table

```sql
-- migration_032 (owner-run + grant to epistemy_app)
CREATE TABLE IF NOT EXISTS scheduled_notice (
    assignment_id UUID NOT NULL,
    recipient     TEXT NOT NULL,          -- student email/id reminded
    offset_key    TEXT NOT NULL,          -- '24h' | '2h'
    org_id        UUID NOT NULL,
    sent_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (assignment_id, recipient, offset_key)
);
```

The PK *is* the idempotency guard — a second attempt to send the same reminder
conflicts and is skipped. Instructor-digest idempotency reuses the existing
`assignment.deadline_notified_at`; auto-submit needs no new column.

## Two open decisions (need your call)

1. **Email provider / send path.** Nothing sends mail today. Options:
   - **Provider API behind a `send_email(to, subject, body)` interface** (Resend /
     SendGrid / Mailgun) — *recommended*: cloud-agnostic, works identically on AWS
     ECS and GCP Cloud Run, key stored in Secret Manager (both clouds, like the
     Anthropic key). One small adapter.
   - **AWS SES** — native on AWS but prod is migrating to GCP, so it'd be rebuilt.
   - **Gmail API** via the `info@epistemy.ai` Workspace — no new vendor, but OAuth/
     domain-wide-delegation setup and per-send quotas.
2. **Trigger platform.** Since prod is GCP-bound, **Cloud Scheduler → the tick
   endpoint** is the forward-looking choice; AWS dev can use EventBridge Scheduler
   (or a lightweight `while True: sleep(300)` loop added to the existing `worker`
   command as an interim, avoiding new infra). Cadence ~5 min — the 24h/2h windows
   tolerate coarse granularity.

Reminder recipients = the course's enrolled roster emails (same source as the
digest's completion denominator).

## Build phases

- **Phase A — pure core (this PR):** `plan_deadline_actions` + tests; builder +
  idempotency rule already shipped. No infra, nothing to deploy.
- **Phase B — IO shell:** `migration_032` (scheduled_notice), the `send_email`
  adapter for the chosen provider, `GET/POST /internal/scheduler/tick` (shared
  secret), and the apply loop wiring planner → actions.
- **Phase C — deploy:** provision the provider key (AWS SM + GCP SM), stand up the
  trigger (Cloud Scheduler / EventBridge), deploy, and verify one digest + one
  reminder + one auto-submit end-to-end on a seeded assignment with a near deadline.

Phase B can land behind the trigger (the endpoint is callable manually for testing
before any scheduler exists), so it's safe to build and verify before Phase C.
