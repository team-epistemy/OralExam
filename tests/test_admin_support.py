"""Per-course admin support (pilot): a platform_admin gets full professor scope on a
course ONLY while that course's admin_support flag is on; every such access and every
flag change is audited; otherwise admins stay view + test (act-as).
"""
import pytest

from backend.api.service import AuthorizationError
from backend.app import course_access as ca
from backend.models import Caller, Role

COURSE = "11111111-1111-1111-1111-111111111111"
ORG = "33333333-3333-3333-3333-333333333333"
M1 = "aaaaaaaa-0000-0000-0000-000000000001"

ADMIN = Caller(user_id="admin@x.edu", org_id=ORG, role=Role.PLATFORM_ADMIN)
PROF = Caller(user_id="prof@x.edu", org_id=ORG, role=Role.PROFESSOR)
STUDENT = Caller(user_id="s@x.edu", org_id=ORG, role=Role.STUDENT)


class FakeCur:
    """Answers by SQL shape: admin_support flag, membership, material row."""

    def __init__(self, support=False, member_role=None, column=True):
        self.support, self.member_role, self.column = support, member_role, column
        self.calls, self._next = [], None

    def execute(self, sql, params=None):
        q = " ".join(sql.split())
        self.calls.append((q, params))
        if "column_name='admin_support'" in q:
            self._next = (1,) if self.column else None
        elif q.startswith("SELECT admin_support FROM course"):
            self._next = (self.support,)
        elif q.startswith("SELECT cm.role"):
            self._next = (self.member_role,) if self.member_role else None
        elif q.startswith("SELECT material_id, course_id"):
            self._next = (M1, COURSE, ORG, "p@x.edu", "doc", None, None)
        elif q.startswith("SELECT id::text FROM auth.app_user"):
            self._next = ("user-1",)
        else:
            self._next = None

    def fetchone(self):
        return self._next

    def fetchall(self):
        return []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def audits(self):
        return [p for q, p in self.calls if q.startswith("INSERT INTO auth.audit_log")]

    def writes(self, prefix):
        return [p for q, p in self.calls if q.startswith(prefix)]


@pytest.fixture(autouse=True)
def _fresh_request_context():
    ca.REQUEST_LABEL.set("PUT /test")
    ca._AUDITED.set(set())


# ── central gate ─────────────────────────────────────────────────────────────

def test_admin_blocked_on_edit_routes_when_support_off():
    cur = FakeCur(support=False)
    with pytest.raises(AuthorizationError):
        ca.require_course_access(cur, ADMIN, COURSE)
    assert cur.audits() == []


def test_admin_blocked_on_unmigrated_db():
    with pytest.raises(AuthorizationError):
        ca.require_course_access(FakeCur(support=True, column=False), ADMIN, COURSE)


def test_admin_gets_full_scope_when_support_on_and_it_is_audited_once_per_request():
    cur = FakeCur(support=True)
    assert ca.require_course_access(cur, ADMIN, COURSE) == "platform_admin"
    ca.require_course_access(cur, ADMIN, COURSE)          # same request, second gate
    audits = cur.audits()
    assert len(audits) == 1
    actor, action, target, org, meta = audits[0]
    assert action == "admin_support.access" and target == f"course:{COURSE}"
    assert org == ORG and '"PUT /test"' in meta


def test_act_as_view_routes_still_open_without_support_and_unaudited():
    cur = FakeCur(support=False)
    assert ca.require_course_access(cur, ADMIN, COURSE, allow_admin=True) == "platform_admin"
    assert cur.audits() == []


def test_professor_rules_unchanged():
    assert ca.require_course_access(FakeCur(member_role="instructor"), PROF, COURSE) == "instructor"
    with pytest.raises(AuthorizationError):
        ca.require_course_access(FakeCur(support=True), PROF, COURSE)   # flag never helps a non-member


def test_students_never_pass_even_with_support_on():
    with pytest.raises(AuthorizationError):
        ca.require_course_access(FakeCur(support=True), STUDENT, COURSE)


def test_toggle_writes_flag_and_audits():
    cur = FakeCur()
    ca.set_admin_support(cur, PROF, COURSE, True)
    assert cur.writes("UPDATE course SET admin_support") == [(True, COURSE)]
    assert cur.audits()[0][1] == "course.admin_support.on"


# ── uploads (presign path) ───────────────────────────────────────────────────

def test_upload_authorizer_admits_admin_only_with_support(monkeypatch):
    from backend.app import factory
    from backend.db.postgres import PostgresRepository

    class _Conn:
        def __init__(self, cur):
            self.cur = cur

        def cursor(self):
            return self.cur

    def authorize(support):
        repo = PostgresRepository(_Conn(FakeCur(support=support)))
        monkeypatch.setattr(repo, "set_tenant", lambda *_: None)
        api = factory.build_api(None, repo, None, None)
        return api.authorize(ADMIN, COURSE)

    assert authorize(True) is True
    assert authorize(False) is False


# ── HTTP routes ──────────────────────────────────────────────────────────────

fastapi = pytest.importorskip("fastapi")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.app import http_app as H  # noqa: E402
from backend.app import routes as R  # noqa: E402


class _Conn:
    def __init__(self, cur):
        self.cur, self.commits = cur, 0

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


@pytest.fixture
def make_client(monkeypatch):
    def _make(support=False, member_role=None):
        state = {"cur": None}

        def _get_conn(_pool):
            state["cur"] = FakeCur(support=support, member_role=member_role)
            return _Conn(state["cur"])

        class _Api:
            def caller_for_org(self, user_id, role, org_id):
                return Caller(user_id=user_id, org_id=org_id, role=Role(role))

        monkeypatch.setattr(H.factory, "get_connection_from_pool", _get_conn)
        monkeypatch.setattr(H.factory, "return_connection_to_pool", lambda *_: None)
        monkeypatch.setattr(H.factory, "build_api", lambda *a, **k: _Api())
        app = FastAPI()
        deps = {"settings": None, "storage": None, "queue": None, "pool": object()}
        H._register_course_ops(app, lambda: deps)
        return TestClient(app), state
    return _make


def _hdrs(role, user):
    return {"x-org-name": ORG, "x-user-id": user, "x-role": role}


ADMIN_H = _hdrs("platform_admin", "admin@x.edu")
WEEK_URL = R.MATERIAL_WEEK.format(material_id=M1)


def test_admin_edit_route_403_when_support_off(make_client):
    c, state = make_client(support=False)
    assert c.put(WEEK_URL, json={"week": 3}, headers=ADMIN_H).status_code == 403
    assert state["cur"].writes("UPDATE material SET week") == []


def test_admin_edit_route_works_and_is_audited_when_support_on(make_client):
    c, state = make_client(support=True)
    r = c.put(WEEK_URL, json={"week": 3}, headers=ADMIN_H)
    assert r.status_code == 200, r.text
    assert state["cur"].writes("UPDATE material SET week") == [(3, M1)]
    assert [a[1] for a in state["cur"].audits()] == ["admin_support.access"]


def test_admin_cannot_create_courses_even_with_support(make_client):
    c, state = make_client(support=True)
    r = c.post(R.COURSE_CREATE, json={"name": "New"}, headers=ADMIN_H)
    assert r.status_code == 403


@pytest.mark.parametrize("role,user,member,expected", [
    ("professor", "prof@x.edu", "instructor", 200),
    ("professor", "other@x.edu", None, 403),
    ("platform_admin", "admin@x.edu", None, 200),
    ("student", "s@x.edu", None, 403),
])
def test_who_may_toggle_admin_support(make_client, role, user, member, expected):
    c, state = make_client(member_role=member)
    url = R.COURSE_ADMIN_SUPPORT.format(course_id=COURSE)
    r = c.put(url, json={"enabled": True}, headers=_hdrs(role, user))
    assert r.status_code == expected, r.text
    flips = state["cur"].writes("UPDATE course SET admin_support") if state["cur"] else []
    assert flips == ([(True, COURSE)] if expected == 200 else [])
