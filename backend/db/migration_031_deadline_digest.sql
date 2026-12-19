-- migration_031: deadline digest to instructors (P-P-4.2). Two columns on
-- assignment: when the check is due, and when we last emailed the digest (the
-- idempotency marker, so the scheduler never double-sends). Columns inherit the
-- table's grants, so no new GRANT is needed. Owner-run (migrate task).
ALTER TABLE assignment ADD COLUMN IF NOT EXISTS deadline_at          TIMESTAMPTZ;
ALTER TABLE assignment ADD COLUMN IF NOT EXISTS deadline_notified_at TIMESTAMPTZ;

-- Scheduler scan: assignments past due that haven't been notified.
CREATE INDEX IF NOT EXISTS assignment_deadline_idx
    ON assignment(deadline_at)
    WHERE deadline_notified_at IS NULL;
