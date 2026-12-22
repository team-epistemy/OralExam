-- migration_epx_001: Epistemy+ recording manifest (never-loses-an-exam).
-- One row per (org, exam) tracks which audio chunk indices have been uploaded and the
-- declared final index, so after a device crash the server can tell the device exactly
-- which gaps to re-send (see epistemy_plus/upload.py:PgManifestStore). Durability here
-- is the no-lost-audio guarantee, so this is an owner-run migration + grant, never a
-- lazy runtime CREATE.
CREATE TABLE IF NOT EXISTS exam_recording (
    org_id      UUID NOT NULL,
    exam_id     TEXT NOT NULL,
    received    INT[] NOT NULL DEFAULT '{}',   -- uploaded chunk indices
    final_index INT,                           -- last chunk index; NULL while still recording
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (org_id, exam_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON exam_recording TO epistemy_app;

-- Tenant isolation, matching the platform's FORCE-RLS pattern on org-scoped tables:
-- every row is visible only under its own org_id (set via app.org_id by the request).
ALTER TABLE exam_recording ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_recording FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS exam_recording_org_isolation ON exam_recording;
CREATE POLICY exam_recording_org_isolation ON exam_recording
    USING (org_id = current_setting('app.org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.org_id', true)::uuid);
