-- Per-course "Allow admin support" (pilot): when true, a platform_admin in the
-- course's org gets full professor scope on THIS course (edits included); every
-- such access is written to auth.audit_log. Default off = admins stay view + test.
-- Idempotent: re-applied every deploy.
ALTER TABLE course ADD COLUMN IF NOT EXISTS admin_support BOOLEAN NOT NULL DEFAULT false;
