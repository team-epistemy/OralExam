"""Professors may only enroll students into / mint join codes for courses they're
staff on (course_member). Admins keep org-wide reach. X-1 guard for auth_routes."""
import pytest

pytest.importorskip("fastapi")
from fastapi import HTTPException  # noqa: E402

from backend.app import auth_routes, course_access  # noqa: E402

COURSE = "11111111-1111-1111-1111-111111111111"


class _Cur:
    def execute(self, *a, **k):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _Conn:
    def cursor(self):
        return _Cur()

    def rollback(self):
        pass


class _Pool:
    def __init__(self):
        self.taken = 0

    def getconn(self):
        self.taken += 1
        return _Conn()


@pytest.fixture(autouse=True)
def _no_pool_return(monkeypatch):
    monkeypatch.setattr(auth_routes.factory, "return_connection_to_pool", lambda p, c: None)


def _role(monkeypatch, value):
    monkeypatch.setattr(course_access, "course_role", lambda cur, cid, email: value)


@pytest.mark.parametrize("member_role", ["instructor", "gsi"])
def test_member_professor_allowed(monkeypatch, member_role):
    _role(monkeypatch, member_role)
    auth_routes._require_course_staff(_Pool(), "professor", "org", "p@x.edu", COURSE)


def test_non_member_professor_denied(monkeypatch):
    _role(monkeypatch, None)
    with pytest.raises(HTTPException) as e:
        auth_routes._require_course_staff(_Pool(), "professor", "org", "p@x.edu", COURSE)
    assert e.value.status_code == 403


def test_malformed_course_id_denied_without_db():
    pool = _Pool()
    with pytest.raises(HTTPException) as e:
        auth_routes._require_course_staff(pool, "professor", "org", "p@x.edu", "not-a-uuid")
    assert e.value.status_code == 403 and pool.taken == 0


def test_admin_and_no_course_skip_check():
    pool = _Pool()
    auth_routes._require_course_staff(pool, "platform_admin", "org", "a@x.edu", COURSE)
    auth_routes._require_course_staff(pool, "professor", "org", "p@x.edu", None)
    assert pool.taken == 0


def test_every_course_scoped_auth_route_calls_the_check():
    import inspect
    src = inspect.getsource(auth_routes.register_auth_routes)
    for name in ("def create_student", "def create_students_batch", "def create_invitation"):
        body = src.split(name, 1)[1].split("@app.", 1)[0]
        assert "_require_course_staff(" in body, name


# ── reset & reveal: student-only, and only within the professor's courses ────

class _ScriptCur(_Cur):
    def __init__(self, rows):
        self.rows = list(rows)

    def fetchone(self):
        return self.rows.pop(0) if self.rows else None


class _ScriptConn(_Conn):
    def __init__(self, rows):
        self.cur = _ScriptCur(rows)

    def cursor(self):
        return self.cur


class _ScriptPool(_Pool):
    def __init__(self, rows):
        super().__init__()
        self.rows = rows

    def getconn(self):
        self.taken += 1
        return _ScriptConn(self.rows)


def test_reset_refuses_non_student_target():
    # target lookup (role='student' filter) finds nothing -> 404, e.g. a professor/admin
    with pytest.raises(HTTPException) as e:
        auth_routes._require_resettable_student(_ScriptPool([None]), "professor",
                                                "org", "p@x.edu", "prof2@x.edu")
    assert e.value.status_code == 404


def test_reset_refuses_student_outside_professors_courses():
    with pytest.raises(HTTPException) as e:
        auth_routes._require_resettable_student(_ScriptPool([(1,), None]), "professor",
                                                "org", "p@x.edu", "kid@x.edu")
    assert e.value.status_code == 404


def test_reset_allows_student_in_professors_course_and_admin_in_org():
    auth_routes._require_resettable_student(_ScriptPool([(1,), (1,)]), "professor",
                                            "org", "p@x.edu", "kid@x.edu")
    auth_routes._require_resettable_student(_ScriptPool([(1,)]), "platform_admin",
                                            "org", "a@x.edu", "kid@x.edu")


def test_reset_gate_runs_before_cognito():
    import inspect
    src = inspect.getsource(auth_routes.register_auth_routes)
    body = src.split("def reset_student_password", 1)[1].split("@app.", 1)[0]
    assert body.index("_require_resettable_student(") < body.index("cognito_reset_password(")


def test_create_student_never_overwrites_an_existing_password():
    import inspect
    src = inspect.getsource(auth_routes.register_auth_routes)
    body = src.split("def create_student(", 1)[1].split("@app.", 1)[0]
    assert "cognito_admin_create(" not in body          # it always set a password
    assert "cognito_provision_student(" in body         # leaves existing users untouched
