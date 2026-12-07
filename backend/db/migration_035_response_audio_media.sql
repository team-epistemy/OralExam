-- Extend session_media.kind to also allow 'response_audio' — the per-answer spoken
-- recording captured alongside the camera proctoring snapshots (reuses the same
-- session_media table, the same proctoring/ storage prefix, and therefore the same
-- 90-day lifecycle). Idempotent: drop + re-add the column CHECK constraint. Owner-run
-- migration (never a lazy runtime CREATE/ALTER). Safe to re-run.

BEGIN;

-- Postgres auto-names the inline column CHECK from migration_029 'session_media_kind_check'.
ALTER TABLE session_media DROP CONSTRAINT IF EXISTS session_media_kind_check;
ALTER TABLE session_media
    ADD CONSTRAINT session_media_kind_check
    CHECK (kind IN ('identity', 'proctor', 'response', 'response_audio'));

COMMIT;
