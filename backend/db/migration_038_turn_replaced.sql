-- A student swapped this question for an alternate (or the stress fallback did):
-- the original question's turns stay in the transcript but are excluded from
-- scoring and analytics. Idempotent: re-applied every deploy.
ALTER TABLE session_turn ADD COLUMN IF NOT EXISTS replaced BOOLEAN NOT NULL DEFAULT false;
