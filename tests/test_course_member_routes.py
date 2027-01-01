"""Multi-instructor courses at the route layer (PRD blocking test X-1).

Access to a course and everything it owns is decided by `course_member`, never
by course.created_by / assignment.created_by. Three layers are pinned here:

  (a) the professor list queries filter by membership, not created_by;
  (b) a STRUCTURAL sweep: every route that addresses a course or a course-owned
      entity must call a membership gate (or sit on the explicit allowlist below);
  (c) the course-member endpoints are wired and 403 a non-member.
"""
import inspect
import re

import pytest

pytest.importorskip("fastapi")  # http_app imports fastapi at module load; CI runs lean deps

from fastapi import FastAPI  # noqa: E402
from fastapi.routing import APIRoute  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.app import http_app as H  # noqa: E402
from backend.app import routes as R  # noqa: E402
from backend.app.course_access import member_filter_sql  # noqa: E402
from backend.models import Caller, Role  # noqa: E402


class _Cursor:
    """Records executed SQL/params; replays canned rows in order."""

    def __init__(self, rows=()):
        self._rows = list(rows)
        self.calls = []
        self.rowcount = 0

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


class _Conn:
    def __init__(self, rows=()):
        self.cur = _Cursor(rows)
        self.commits = 0

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


class _Repo:
    def __init__(self, rows=()):
        self.conn = _Conn(rows)


# ── (a) list queries filter by membership ────────────────────────────────────

_MEMBER_PREDICATE = " ".join(member_filter_sql("c.course_id").split())


@pytest.mark.parametrize("fn", [H._query_courses, H._query_recent_uploads,
                                H._query_active_assignments])
def test_list_queries_use_membership_not_created_by(fn):
    repo = _Repo()
    fn(repo, "org-1", "prof@x.edu")
    sql, params = repo.conn.cur.calls[-1]
    assert _MEMBER_PREDICATE in sql
    assert "FROM course_member cm" in sql
    assert "created_by = %s" not in sql
    assert params[-1] == "prof@x.edu"          # the single email param
    assert sql.count("%s") == len(params)


@pytest.mark.parametrize("fn", [H._query_courses, H._query_recent_uploads,
                                H._query_active_assignments])
def test_list_queries_without_owner_have_no_member_filter(fn):
    repo = _Repo()
    fn(repo, "org-1", None)
    sql, params = repo.conn.cur.calls[-1]
    assert "course_member" not in sql
    assert tuple(params) == ("org-1",)


def test_abandoned_draft_cleanup_stays_scoped_to_the_callers_own_drafts():
    """Opening a course must never delete a co-instructor's in-progress draft."""
    repo = _Repo([[]])
    H._cleanup_abandoned_drafts(repo, "course-1", "org-1", "prof@x.edu")
    sql, params = repo.conn.cur.calls[0]
    assert "created_by = %s" in sql and "status = 'draft'" in sql
    assert params == ("course-1", "org-1", "prof@x.edu")


# ── (b) structural X-1 sweep ─────────────────────────────────────────────────

# Path / signature params that identify a course or something a course owns.
_COURSE_SCOPED_PARAMS = {
    "course_id", "course_name", "assignment_id", "session_id", "question_id",
    "question_set_id", "material_id", "material_version_id", "version_id",
    "turn_id", "grade_id",
}

# Any of these in the handler source counts as the membership check.
_GATES = (
    "_require_course_access", "_require_entity_access",
    "_require_exam_session_access", "_require_turn_access", "_require_grade_access",
    "_require_course_access_pred",
    # Mixed-role readers: professors -> _require_course_access (membership),
    # students -> enrolment (see tests/test_student_course_gates.py).
    "_require_course_reader", "_require_assignment_reader",
)

# Routes intentionally NOT gated in the handler. Every entry needs a reason; adding a
# course-scoped professor route without a gate (and without an entry here) fails.
_ALLOWLIST = {
    # Material registration: authorised inside MaterialsApi.register via
    # factory.build_api's course-membership `authorize` callback.
    ("POST", R.REGISTER),
    # Exam-taking routes: own-session only (exam_session.student_id == caller). A
    # professor reaches them only for their own preview session, which
    # ASSIGNMENT_START already membership-gated.
    ("POST", R.SESSION_ANSWER),
    ("POST", R.SESSION_ANSWER_AUDIO_URL),
    ("POST", R.SESSION_INTEGRITY),
    ("POST", R.SESSION_COMPLETE),
    ("POST", R.SESSION_ALTERNATE),
    ("GET", R.SESSION_EDS),
    # Platform-admin-only tooling (org-wide by design).
    ("GET", R.ADMIN_EVAL_PROMPT),
    ("PUT", R.ADMIN_TESTING_QUESTION_EVAL),
}
# Public credential-free demo routes are token-scoped (self-authenticating).
_ALLOWLIST_PREFIXES = ("/api/demo/",)


def _all_routes():
    app = FastAPI()
    H._register_routes(app, lambda: {})  # registration never calls deps
    return [r for r in app.routes if isinstance(r, APIRoute)]


def _course_scoped(route) -> bool:
    """Path ids, handler params, AND ids carried in a pydantic request body."""
    names = set(re.findall(r"{(\w+)}", route.path))
    for name, param in inspect.signature(route.endpoint).parameters.items():
        names.add(name)
        ann = param.annotation
        if isinstance(ann, type) and hasattr(ann, "model_fields"):
            names |= set(ann.model_fields)
    return bool(names & _COURSE_SCOPED_PARAMS)


def _calls_a_gate(endpoint) -> bool:
    """True only if the handler (incl. its nested _do) actually CALLS a gate — a
    gate name in a comment, docstring or string literal doesn't count."""
    import ast
    import textwrap
    tree = ast.parse(textwrap.dedent(inspect.getsource(endpoint)))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            name = fn.id if isinstance(fn, ast.Name) else getattr(fn, "attr", None)
            if name in _GATES:
                return True
    return False


def _is_allowlisted(method, path) -> bool:
    return (method, path) in _ALLOWLIST or path.startswith(_ALLOWLIST_PREFIXES)


def test_every_course_scoped_route_checks_course_membership():
    missing = []
    for route in _all_routes():
        if not _course_scoped(route):
            continue
        gated = _calls_a_gate(route.endpoint)
        for method in route.methods:
            if _is_allowlisted(method, route.path):
                continue
            if not gated:
                missing.append(f"{method} {route.path}")
    assert not missing, ("course-scoped routes without a course_member gate "
                         "(add _require_course_access/_require_entity_access, or an "
                         "allowlist entry with a reason): " + ", ".join(sorted(missing)))


def test_sweep_actually_covers_the_known_course_routes():
    """Guard the guard: the sweep must see the routes X-1 is about."""
    seen = {(m, r.path) for r in _all_routes() if _course_scoped(r) for m in r.methods}
    for key in [("POST", R.ASSIGNMENTS_LIST), ("POST", R.ASSIGNMENT_PUBLISH),
                ("POST", R.ASSIGNMENT_UPDATE), ("GET", R.COURSE_STUDENTS),
                ("POST", R.GRADE_OVERRIDE), ("GET", R.COURSE_MEMBERS),
                ("DELETE", R.COURSE_MEMBER)]:
        assert key in seen, key


def test_gate_detector_ignores_comments_and_strings():
    def fake_handler():
        # _require_course_access(repo, caller, course_id)
        "_require_entity_access"
        return None

    def real_handler(repo, caller, cid):
        def _do():
            return H._require_course_access(repo, caller, cid)
        return _do

    assert not _calls_a_gate(fake_handler)
    assert _calls_a_gate(real_handler)


def test_allowlist_entries_are_real_routes():
    paths = {(m, r.path) for r in _all_routes() for m in r.methods}
    stale = [k for k in _ALLOWLIST if k not in paths]
    assert not stale, f"allowlist entries that no longer exist: {stale}"


def test_assignment_gates_no_longer_compare_assignment_created_by():
    """Publish / discard / update gated on membership, not authorship."""
    for route in _all_routes():
        if route.path in (R.ASSIGNMENT_PUBLISH, R.ASSIGNMENT_DISCARD, R.ASSIGNMENT_UPDATE):
            src = inspect.getsource(route.endpoint)
            assert "created_by = %s" not in src, route.path
            assert "_require_entity_access" in src, route.path


# ── (c) member endpoints over HTTP ───────────────────────────────────────────

COURSE = "11111111-1111-1111-1111-111111111111"
USER = "22222222-2222-2222-2222-222222222222"
ORG = "33333333-3333-3333-3333-333333333333"


@pytest.fixture
def client(monkeypatch):
    """App with only course ops registered, a fake pool/connection and a stub API."""
    state = {"role": None, "conn": None, "added": None, "removed": None}

    def _get_conn(_pool):
        state["conn"] = _Conn()
        return state["conn"]

    class _Api:
        def caller_for_org(self, user_id, role, org_id):
            return Caller(user_id=user_id, org_id=org_id, role=Role(role))

    monkeypatch.setattr(H.factory, "get_connection_from_pool", _get_conn)
    monkeypatch.setattr(H.factory, "return_connection_to_pool", lambda *_: None)
    monkeypatch.setattr(H.factory, "build_api", lambda *a, **k: _Api())
    monkeypatch.setattr(H._ca, "course_role", lambda cur, cid, email: state["role"])
    monkeypatch.setattr(H._ca, "list_members", lambda cur, cid: [
        {"app_user_id": USER, "email": "a@x.edu", "role": "instructor", "created_at": None}])

    def _add(cur, caller, cid, email, role):
        state["added"] = (cid, email, role)
        return {"app_user_id": USER, "email": email, "role": role}

    def _remove(cur, caller, cid, uid):
        state["removed"] = (cid, uid)

    monkeypatch.setattr(H._ca, "add_member", _add)
    monkeypatch.setattr(H._ca, "remove_member", _remove)

    app = FastAPI()
    deps = {"settings": None, "storage": None, "queue": None, "pool": object()}
    H._register_course_ops(app, lambda: deps)
    return TestClient(app), state


_HDRS = {"x-org-name": ORG, "x-user-id": "prof@x.edu", "x-role": "professor"}
_MEMBERS = R.COURSE_MEMBERS.format(course_id=COURSE)
_MEMBER = R.COURSE_MEMBER.format(course_id=COURSE, app_user_id=USER)


def test_non_member_gets_403_on_every_member_endpoint(client):
    c, state = client
    state["role"] = None
    assert c.get(_MEMBERS, headers=_HDRS).status_code == 403
    assert c.post(_MEMBERS, json={"email": "b@x.edu"}, headers=_HDRS).status_code == 403
    assert c.delete(_MEMBER, headers=_HDRS).status_code == 403
    assert state["added"] is None and state["removed"] is None


def test_student_role_rejected(client):
    c, state = client
    state["role"] = "instructor"
    r = c.get(_MEMBERS, headers={**_HDRS, "x-role": "student"})
    assert r.status_code == 403


def test_member_lists_members(client):
    c, state = client
    state["role"] = "gsi"  # GSIs have full access for now
    r = c.get(_MEMBERS, headers=_HDRS)
    assert r.status_code == 200
    assert r.json() == {"members": [
        {"app_user_id": USER, "email": "a@x.edu", "role": "instructor", "created_at": None}]}


def test_member_adds_member_default_role_instructor_and_commits(client):
    c, state = client
    state["role"] = "instructor"
    r = c.post(_MEMBERS, json={"email": "b@x.edu"}, headers=_HDRS)
    assert r.status_code == 201
    assert r.json() == {"app_user_id": USER, "email": "b@x.edu", "role": "instructor"}
    assert state["added"] == (COURSE, "b@x.edu", "instructor")
    assert state["conn"].commits >= 1


def test_add_member_rejects_unknown_role(client):
    c, state = client
    state["role"] = "instructor"
    r = c.post(_MEMBERS, json={"email": "b@x.edu", "role": "owner"}, headers=_HDRS)
    assert r.status_code == 422
    assert state["added"] is None


def test_member_removes_member(client):
    c, state = client
    state["role"] = "instructor"
    r = c.delete(_MEMBER, headers=_HDRS)
    assert r.status_code == 200
    assert r.json() == {"removed": USER}
    assert state["removed"] == (COURSE, USER)


def test_remove_member_bad_id_is_400(client):
    c, state = client
    state["role"] = "instructor"
    r = c.delete(R.COURSE_MEMBER.format(course_id=COURSE, app_user_id="nope"), headers=_HDRS)
    assert r.status_code == 400


def test_non_member_cannot_act_on_course_by_id(client):
    """X-1: a professor in the same org but not on the course is refused."""
    c, state = client
    state["role"] = None
    for method, path in [("get", R.COURSE_STUDENTS), ("get", R.COURSE_SESSIONS),
                         ("get", R.COURSE_SYLLABUS), ("delete", R.COURSE_GET)]:
        r = getattr(c, method)(path.format(course_id=COURSE), headers=_HDRS)
        assert r.status_code == 403, (method, path)


def test_create_course_with_existing_name_requires_membership(client):
    """get_or_create_course resolves by name — a non-member can't 'create' their
    way into someone else's course."""
    c, state = client
    state["role"] = None

    orig = H.factory.get_connection_from_pool

    def _conn_with_existing(_pool):
        conn = orig(_pool)
        conn.cur._rows = [(COURSE,)]  # SELECT course_id ... WHERE course_name = ...
        return conn

    H.factory.get_connection_from_pool = _conn_with_existing
    r = c.post(R.COURSE_CREATE, json={"name": "CS101"}, headers=_HDRS)
    assert r.status_code == 403
