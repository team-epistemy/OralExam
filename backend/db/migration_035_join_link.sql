-- migration_035: credential-free student JOIN links (S-E-1.1 / STU-1).
-- Unlike demo_link (anonymous, assignment-scoped), a join_link is bound to ONE
-- enrolled student email in a course: visiting it opens that student's REAL check
-- (exam_session.student_id = the email), so results count and tie to enrollment —
-- no Cognito sign-in and no re-registration. The token itself is the credential, so
-- links are per-student, expiring, and suitable for a low-stakes knowledge check.
CREATE TABLE IF NOT EXISTS join_link (
    token         TEXT PRIMARY KEY,
    org_id        UUID NOT NULL,
    course_id     UUID NOT NULL,
    student_email TEXT NOT NULL,
    expires_at    TIMESTAMPTZ NOT NULL,
    used_at       TIMESTAMPTZ,          -- first redemption; links stay usable (resume) but we record first use
    created_by    TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_join_link_org ON join_link(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_join_link_course ON join_link(course_id, lower(student_email));

GRANT SELECT, INSERT, UPDATE, DELETE ON join_link TO epistemy_app;
