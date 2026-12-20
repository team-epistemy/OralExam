-- migration_032: reminder idempotency ledger for the deadline scheduler
-- (S-C-3.3). One row per (assignment, recipient, reminder-offset) that has been
-- sent; the PK is the guard so a reminder is never sent twice. Instructor-digest
-- idempotency reuses assignment.deadline_notified_at (migration_031); auto-submit
-- needs no marker (it's a status transition). Owner-run (migrate task).
CREATE TABLE IF NOT EXISTS scheduled_notice (
    assignment_id UUID NOT NULL,
    recipient     TEXT NOT NULL,
    offset_key    TEXT NOT NULL,
    org_id        UUID NOT NULL,
    sent_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (assignment_id, recipient, offset_key)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON scheduled_notice TO epistemy_app;
