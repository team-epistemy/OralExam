-- migration_032: topics an instructor flags to revisit (P-P-4.1). Scoped to a course
-- (+ optional assignment), surfaced on the instructor view now and on the GSI section
-- view once that role exists. Owner-created (migrate task); the runtime role lacks
-- CREATE, so the endpoint guards on to_regclass and reports clearly if un-migrated.
CREATE TABLE IF NOT EXISTS topic_flag (
    flag_id        UUID PRIMARY KEY,
    org_id         UUID NOT NULL,
    course_id      UUID NOT NULL,
    assignment_id  UUID,
    concept_id     TEXT NOT NULL,
    label          TEXT,
    note           TEXT,
    flagged_by     TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_topic_flag_course ON topic_flag(course_id, resolved_at, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON topic_flag TO epistemy_app;
