"""Course membership (co-instructors / GSIs): course_member gates course access.

No real database: a scripted cursor records SQL and replays canned rows, so these
pin the access logic in backend/app/course_access.py. No fastapi import."""
import pathlib

import pytest

from backend.app import course_access as ca
from backend.api.service import AuthorizationError
from backend.db.memory import InMemoryRepository
from backend.models import Caller, Role

MIGRATION = (pathlib.Path(__file__).resolve().parent.parent
             / "backend" / "db" / "migration_030_course_member.sql")

PROF = Caller(user_id="Prof_A@x.edu", org_id="00000000-0000-0000-0000-000000000001",
              role=Role.PROFESSOR)
COURSE = "11111111-1111-1111-1111-111111111111"


class _Cursor:
    """Records executed SQL/params; replays canned fetch results in order."""

    def __init__(self, rows=()):
        self._rows = list(rows)
        self.calls = []

    def execute(self, sql, params=None):
        self.calls.append((" ".join(sql.split()), params))

    def fetchone(self):
        return self._rows.pop(0) if self._rows else None

    def fetchall(self):
        return self._rows.pop(0) if self._rows else []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def sql_matching(self, needle):
        return [s for s, _ in self.calls if needle in s]


# ── require_course_access / member_filter_sql ───────────────────────────────

@pytest.mark.parametrize("role", ["instructor", "gsi"])
def test_require_course_access_allows_members(role):
    cur = _Cursor([(role,)])
    assert ca.require_course_access(cur, PROF, COURSE) == role
    sql, params = cur.calls[0]
    assert "course_member" in sql and "lower(u.email) = lower(%s)" in sql
    assert params == (COURSE, PROF.user_id)


def test_require_course_access_denies_non_member():
    with pytest.raises(AuthorizationError):
        ca.require_course_access(_Cursor([None]), PROF, COURSE)


def test_require_course_access_denies_missing_course_id_without_query():
    cur = _Cursor()
    with pytest.raises(AuthorizationError):
        ca.require_course_access(cur, PROF, None)
    assert cur.calls == []


def test_require_course_access_respects_narrowed_roles():
    with pytest.raises(AuthorizationError):
        ca.require_course_access(_Cursor([("gsi",)]), PROF, COURSE, roles=("instructor",))


def test_member_filter_sql_single_param_lowercased_email():
    sql = ca.member_filter_sql("c.course_id")
    assert sql.count("%s") == 1
    assert "lower(u.email) = lower(%s)" in sql
    assert "cm.course_id = c.course_id" in sql
    assert sql.startswith("EXISTS (")


def test_require_entity_access_resolves_course_then_checks():
    cur = _Cursor([(COURSE,), ("instructor",)])
    assert ca.require_entity_access(cur, PROF, "assignment", "a1") == COURSE
    assert "FROM assignment WHERE assignment_id::text = %s" in cur.calls[0][0]


def test_require_entity_access_unknown_entity_denied():
    with pytest.raises(AuthorizationError):
        ca.require_entity_access(_Cursor([None]), PROF, "question", "q1")


# ── add_member ───────────────────────────────────────────────────────────────

def test_add_member_adds_professor_account_and_audits():
    # rows: caller access, target lookup, downgrade check (gsi), added_by id, audit actor id
    cur = _Cursor([("instructor",), ("u2",), (2, False), ("u1",), ("u1",)])
    out = ca.add_member(cur, PROF, COURSE, "  co@x.edu ", "gsi")
    assert out == {"app_user_id": "u2", "email": "co@x.edu", "role": "gsi"}
    lookup_sql, lookup_params = cur.calls[1]
    assert "org_id = %s::uuid" in lookup_sql and "role = 'professor'" in lookup_sql
    assert "LIMIT 1" in lookup_sql and lookup_params == ("co@x.edu", PROF.org_id)
    assert cur.sql_matching("FOR UPDATE")
    ins = [c for c in cur.calls if "INSERT INTO course_member" in c[0]][0]
    assert ins[1] == (COURSE, "u2", "gsi", "u1", COURSE)
    assert cur.sql_matching("INSERT INTO auth.audit_log")


def test_add_member_instructor_skips_downgrade_check():
    cur = _Cursor([("instructor",), ("u2",), ("u1",), ("u1",)])
    ca.add_member(cur, PROF, COURSE, "co@x.edu", "instructor")
    assert not cur.sql_matching("count(*)")
    assert cur.sql_matching("INSERT INTO course_member")


def test_add_member_refuses_downgrading_last_instructor_to_gsi():
    cur = _Cursor([("instructor",), ("u1",), (1, True)])
    with pytest.raises(ValueError, match="at least one instructor"):
        ca.add_member(cur, PROF, COURSE, "prof_a@x.edu", "gsi")
    assert not cur.sql_matching("INSERT INTO course_member")


def test_add_member_rejects_non_staff_or_unknown_email():
    # The lookup only matches professor-role accounts in the caller's org, so a
    # student account and an unknown email both come back empty.
    cur = _Cursor([("instructor",), None])
    with pytest.raises(ValueError, match="no staff"):
        ca.add_member(cur, PROF, COURSE, "kid@x.edu", "gsi")
    assert not cur.sql_matching("INSERT INTO course_member")


def test_add_member_rejects_bad_role():
    cur = _Cursor([("instructor",)])
    with pytest.raises(ValueError, match="role"):
        ca.add_member(cur, PROF, COURSE, "co@x.edu", "owner")
    assert not cur.sql_matching("INSERT INTO course_member")


def test_add_member_requires_caller_access():
    cur = _Cursor([None])
    with pytest.raises(AuthorizationError):
        ca.add_member(cur, PROF, COURSE, "co@x.edu", "gsi")


# ── remove_member ────────────────────────────────────────────────────────────

def test_remove_member_refuses_last_instructor():
    cur = _Cursor([("instructor",), ("instructor",), (1, True)])
    with pytest.raises(ValueError, match="at least one instructor"):
        ca.remove_member(cur, PROF, COURSE, "u1")
    assert not cur.sql_matching("DELETE FROM course_member")


def test_remove_member_locks_course_before_counting():
    cur = _Cursor([("instructor",), ("instructor",), (2, True), ("u1",)])
    ca.remove_member(cur, PROF, COURSE, "u2")
    sqls = [s for s, _ in cur.calls]
    lock = next(i for i, s in enumerate(sqls) if "FOR UPDATE" in s)
    count = next(i for i, s in enumerate(sqls) if "count(*)" in s)
    assert lock < count
    assert cur.sql_matching("DELETE FROM course_member")
    assert cur.sql_matching("INSERT INTO auth.audit_log")


def test_remove_member_allows_gsi():
    cur = _Cursor([("instructor",), ("gsi",), (1, False), ("u1",)])
    ca.remove_member(cur, PROF, COURSE, "u9")
    assert cur.sql_matching("DELETE FROM course_member")


def test_remove_member_unknown_member():
    with pytest.raises(ValueError, match="not a member"):
        ca.remove_member(_Cursor([("instructor",), None]), PROF, COURSE, "u9")


def test_migration_backfill_is_one_shot_per_course():
    sql = MIGRATION.read_text()
    assert "NOT EXISTS (SELECT 1 FROM course_member m WHERE m.course_id = c.course_id)" in sql


# ── add_creator_membership ───────────────────────────────────────────────────

@pytest.mark.parametrize("email", [None, ""])
def test_add_creator_membership_noop_for_empty_email(email):
    cur = _Cursor()
    ca.add_creator_membership(cur, PROF.org_id, COURSE, email)
    assert cur.calls == []


def test_add_creator_membership_inserts_same_org_instructor():
    cur = _Cursor()
    ca.add_creator_membership(cur, PROF.org_id, COURSE, "Prof_A@x.edu")
    sql, params = cur.calls[0]
    assert "INSERT INTO course_member" in sql and "'instructor'" in sql
    assert "ON CONFLICT (course_id, app_user_id) DO NOTHING" in sql
    assert "u.org_id = %s::uuid" in sql
    assert params == (COURSE, PROF.org_id, "Prof_A@x.edu", PROF.org_id)


def test_postgres_insert_course_adds_creator_membership_same_transaction():
    from backend.db.postgres import PostgresRepository

    class _Conn:
        def __init__(self):
            self.cur = _Cursor()
            self.commits = 0

        def cursor(self):
            return self.cur

        def commit(self):
            self.commits += 1

    conn = _Conn()
    repo = PostgresRepository(conn)
    course = repo._insert_course(PROF.org_id, "CS101", "prof_a@x.edu")
    sqls = [s for s, _ in conn.cur.calls]
    assert sqls[0].startswith("INSERT INTO course ")
    assert sqls[1].startswith("INSERT INTO course_member")
    assert conn.cur.calls[1][1][0] == course.course_id
    assert conn.commits == 1


# ── in-memory repo ───────────────────────────────────────────────────────────

def test_memory_repo_creator_becomes_member_case_insensitive():
    repo = InMemoryRepository()
    repo.set_tenant("org1")
    c = repo.get_or_create_course("org1", "CS101", "Prof_A@X.edu")
    assert repo.is_course_member(c.course_id, "prof_a@x.edu")
    assert repo.is_course_member(c.course_id, " PROF_A@x.EDU ")
    assert not repo.is_course_member(c.course_id, "prof_b@x.edu")
    assert not repo.is_course_member(c.course_id, None)


def test_memory_repo_course_without_creator_has_no_members():
    repo = InMemoryRepository()
    c = repo.get_or_create_course("org1", "CS101")
    assert not repo.is_course_member(c.course_id, "prof_a@x.edu")


def test_memory_repo_co_instructor_can_upload():
    from backend.app import factory
    from backend.async_jobs.queue import InMemoryQueue
    from backend.models import PresignRequest
    from backend.testing.fakes import FakeS3

    repo = InMemoryRepository()
    api = factory.build_api(None, repo, FakeS3(), InMemoryQueue())
    repo.set_tenant("org1")
    c = repo.get_or_create_course("org1", "CS101", "prof_a@x.edu")
    co = Caller(user_id="prof_b@x.edu", org_id="org1", role=Role.PROFESSOR)
    req = PresignRequest(file_name="l.md", mime_type="text/markdown", bytes=10)
    with pytest.raises(AuthorizationError):
        api.presign(co, c.course_id, req)
    repo.add_course_member(c.course_id, "Prof_B@x.edu", "gsi")
    api.presign(co, c.course_id, req)  # now a member: allowed


# ── migration_030 ────────────────────────────────────────────────────────────

def test_migration_030_shape():
    sql = MIGRATION.read_text()
    norm = " ".join(sql.split())
    assert "BEGIN;" in sql and "COMMIT;" in sql
    assert "CREATE TABLE IF NOT EXISTS course_member" in norm
    assert "ALTER TABLE course_member FORCE ROW LEVEL SECURITY" in norm
    assert "CHECK (role IN ('instructor','gsi'))" in norm
    assert "PRIMARY KEY (course_id, app_user_id)" in norm
    assert "REFERENCES course(course_id) ON DELETE CASCADE" in norm
    assert "course_member_tenant" in norm
    assert "GRANT SELECT, INSERT, UPDATE, DELETE ON course_member TO epistemy_app" in norm
    # backfill: creator -> instructor, same org, case-insensitive email, idempotent
    assert "INSERT INTO course_member" in norm
    assert "lower(u.email) = lower(c.created_by)" in norm
    assert "u.org_id = c.org_id" in norm
    assert "ON CONFLICT (course_id, app_user_id) DO NOTHING" in norm


def test_migration_030_wired_into_migrate():
    main = (MIGRATION.parent.parent / "app" / "main.py").read_text()
    assert "migration_030_course_member.sql" in main
