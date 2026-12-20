-- migration_030_course_member.sql
-- Multi-instructor courses: course_member is the single source of truth for who
-- may act on a course (co-instructors, GSIs). Both roles carry the same full
-- course scope for now. course.created_by stays as historical attribution only.
-- Idempotent (IF NOT EXISTS + guarded policy/grant + ON CONFLICT backfill),
-- safe to re-run.
BEGIN;

CREATE TABLE IF NOT EXISTS course_member (
    course_id   UUID NOT NULL REFERENCES course(course_id) ON DELETE CASCADE,
    app_user_id UUID NOT NULL REFERENCES auth.app_user(id),
    org_id      UUID NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('instructor','gsi')),
    added_by    UUID REFERENCES auth.app_user(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (course_id, app_user_id)
);
CREATE INDEX IF NOT EXISTS idx_course_member_user ON course_member(app_user_id);

-- RLS: tenant isolation by org, consistent with the other public tables.
ALTER TABLE course_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_member FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                   WHERE tablename='course_member' AND policyname='course_member_tenant') THEN
        CREATE POLICY course_member_tenant ON course_member
            USING (org_id = current_setting('app.org_id')::uuid);
    END IF;
END $$;

-- Least-privilege grants for the runtime role (skipped if the role is absent,
-- e.g. a bare local database).
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'epistemy_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON course_member TO epistemy_app;
    END IF;
END $$;

-- Backfill: each course's creator (course.created_by email) becomes an
-- 'instructor'. course and course_member are FORCE RLS, so the tenant var is
-- bound per org (transaction-local; reverts at COMMIT). Courses whose creator has
-- no app_user in the same org are skipped.
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT org_id FROM org LOOP
        PERFORM set_config('app.org_id', r.org_id::text, true);
        INSERT INTO course_member (course_id, app_user_id, org_id, role)
        SELECT c.course_id, u.id, c.org_id, 'instructor'
          FROM course c
          JOIN auth.app_user u
            ON u.org_id = c.org_id
           AND lower(u.email) = lower(c.created_by)
         WHERE c.org_id = r.org_id
           AND c.created_by IS NOT NULL
           AND c.created_by <> ''
           -- One-shot per course: this file re-runs on every migrate, so only seed
           -- courses with NO members yet. Otherwise a creator who was deliberately
           -- removed would be silently re-added (unaudited) on the next deploy.
           AND NOT EXISTS (SELECT 1 FROM course_member m WHERE m.course_id = c.course_id)
        ON CONFLICT (course_id, app_user_id) DO NOTHING;
    END LOOP;
END $$;

COMMIT;
