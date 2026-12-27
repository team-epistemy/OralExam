"""Students see a course — and anything it owns — only when enrolled in it.

Product rule: the professor decides enrolment (auth.enrollment by app_user,
mirrored in public.enrollment by email). A student never sees DRAFT assignments,
and reads only their OWN exam sessions / turns / evaluations / grades. Professors
stay gated by course_member; platform admins keep org-wide reach.

Pinned here:
  (a) the gate helpers in http_app (enrolment, draft hiding, own-session);
  (b) a STRUCTURAL sweep: every course-scoped route a non-professor can reach
      (no up-front professor/admin-only rejection) must call a student gate, or
      sit on the commented allowlist below;
  (c) a few routes end-to-end over HTTP with a fake connection.
"""
import ast
import inspect
import re
import textwrap

import pytest

pytest.importorskip("fastapi")  # http_app imports fastapi at module load; CI runs lean deps

from fastapi import FastAPI  # noqa: E402
from fastapi.routing import APIRoute  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.api.service import AuthorizationError  # noqa: E402
from backend.app import http_app as H  # noqa: E402
from backend.app import routes as R  # noqa: E402
from backend.models import Caller, Role  # noqa: E402

COURSE = "11111111-1111-1111-1111-111111111111"
ASSIGNMENT = "44444444-4444-4444-4444-444444444444"
SESSION = "55555555-5555-5555-5555-555555555555"
TURN = "66666666-6666-6666-6666-666666666666"
ORG = "33333333-3333-3333-3333-333333333333"
STUDENT = "Stu@X.edu"


# ── fake DB: answers by SQL substring, records every statement ────────────────

class _Cursor:
    def __init__(self, db):
        self.db = db
        self._rows = []
        self.rowcount = 0

    def execute(self, sql, params=None):
        flat = " ".join(sql.split())
        self.db.calls.append((flat, params))
        self._rows = list(self.db.respond(flat, params))

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _DB:
    """`answers` maps an SQL substring to the rows it returns (first match wins)."""

    def __init__(self, answers=None):
        self.answers = dict(answers or {})
        self.calls = []
        self.commits = 0

    def respond(self, sql, params):
        for key, rows in self.answers.items():
            if key in sql:
                return rows(params) if callable(rows) else rows
        return []

    def cursor(self):
        return _Cursor(self)

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass

    def sql(self):
        return [c[0] for c in self.calls]


class _Repo:
    def __init__(self, db):
        self.conn = db

    def set_tenant(self, org_id):
        pass


def _caller(role, user=STUDENT):
    return Caller(user_id=user, org_id=ORG, role=role)


_ENROLL_Q = "SELECT 1 FROM course c WHERE c.course_id = %s::uuid"


def _db(enrolled=True, has_pub=True, assignment=("draft",), extra=None):
    answers = dict(extra or {})
    answers["to_regclass('public.enrollment')"] = [("enrollment",) if has_pub else (None,)]
    answers[_ENROLL_Q] = [(1,)] if enrolled else []
    if assignment is not None:
        answers["SELECT course_id, status FROM assignment"] = [(COURSE, assignment[0])]
    return _DB(answers)


# ── (a) helpers ──────────────────────────────────────────────────────────────

def test_enrolled_student_allowed_and_query_uses_lowercased_email():
    db = _db(enrolled=True)
    assert H._require_student_enrolled(_Repo(db), _caller(Role.STUDENT), COURSE) == COURSE
    sql, params = next(c for c in db.calls if _ENROLL_Q in c[0])
    assert params == (COURSE, "stu@x.edu", "stu@x.edu")
    assert "FROM enrollment e" in sql and "auth.enrollment" in sql


def test_enrolment_check_skips_missing_public_enrollment_table():
    db = _db(enrolled=True, has_pub=False)
    H._require_student_enrolled(_Repo(db), _caller(Role.STUDENT), COURSE)
    sql, params = next(c for c in db.calls if _ENROLL_Q in c[0])
    assert "FROM enrollment e" not in sql and "auth.enrollment" in sql
    assert params == (COURSE, "stu@x.edu", "stu@x.edu")


def test_non_enrolled_student_is_403():
    db = _db(enrolled=False)
    with pytest.raises(AuthorizationError):
        H._require_student_enrolled(_Repo(db), _caller(Role.STUDENT), COURSE)
    with pytest.raises(AuthorizationError):
        H._require_course_reader(_Repo(db), _caller(Role.STUDENT), COURSE)


@pytest.mark.parametrize("bad", ["not-a-uuid", "", None, "1; DROP TABLE x"])
def test_malformed_ids_are_403_without_touching_the_db(bad):
    db = _db()
    with pytest.raises(AuthorizationError):
        H._require_student_enrolled(_Repo(db), _caller(Role.STUDENT), bad)
    with pytest.raises(AuthorizationError):
        H._require_assignment_reader(_Repo(db), _caller(Role.STUDENT), bad)
    assert db.calls == []


def test_professor_reader_uses_membership_not_enrolment(monkeypatch):
    seen = []
    monkeypatch.setattr(H._ca, "course_role",
                        lambda cur, cid, email: seen.append((cid, email)) or "gsi")
    db = _db(enrolled=False)
    prof = _caller(Role.PROFESSOR, "prof@x.edu")
    assert H._require_course_reader(_Repo(db), prof, COURSE) == COURSE
    assert seen == [(COURSE, "prof@x.edu")]
    assert not any(_ENROLL_Q in s for s in db.sql())

    monkeypatch.setattr(H._ca, "course_role", lambda cur, cid, email: None)
    with pytest.raises(AuthorizationError):
        H._require_course_reader(_Repo(db), prof, COURSE)


def test_platform_admin_reader_is_allowed_without_queries():
    db = _db(enrolled=False)
    assert H._require_course_reader(_Repo(db), _caller(Role.PLATFORM_ADMIN), COURSE) == COURSE
    assert db.calls == []


def test_draft_assignment_is_hidden_from_an_enrolled_student():
    db = _db(enrolled=True, assignment=("draft",))
    with pytest.raises(AuthorizationError, match="assignment not found"):
        H._require_assignment_reader(_Repo(db), _caller(Role.STUDENT), ASSIGNMENT)


@pytest.mark.parametrize("status", ["active", "closed"])
def test_published_assignment_visible_to_enrolled_student(status):
    db = _db(enrolled=True, assignment=(status,))
    assert H._require_assignment_reader(_Repo(db), _caller(Role.STUDENT), ASSIGNMENT) == COURSE


def test_published_assignment_hidden_from_non_enrolled_student():
    db = _db(enrolled=False, assignment=("active",))
    with pytest.raises(AuthorizationError):
        H._require_assignment_reader(_Repo(db), _caller(Role.STUDENT), ASSIGNMENT)


def test_missing_assignment_looks_like_not_found():
    db = _db(assignment=None)
    with pytest.raises(AuthorizationError, match="assignment not found"):
        H._require_assignment_reader(_Repo(db), _caller(Role.STUDENT), ASSIGNMENT)


def test_professor_member_may_read_a_draft(monkeypatch):
    monkeypatch.setattr(H._ca, "course_role", lambda cur, cid, email: "instructor")
    db = _db(enrolled=False, assignment=("draft",))
    prof = _caller(Role.PROFESSOR, "prof@x.edu")
    assert H._require_assignment_reader(_Repo(db), prof, ASSIGNMENT) == COURSE
    monkeypatch.setattr(H._ca, "course_role", lambda cur, cid, email: None)
    with pytest.raises(AuthorizationError):
        H._require_assignment_reader(_Repo(db), prof, ASSIGNMENT)


def test_admin_may_read_a_draft():
    db = _db(enrolled=False, assignment=("draft",))
    assert H._require_assignment_reader(_Repo(db), _caller(Role.PLATFORM_ADMIN), ASSIGNMENT) == COURSE


def test_own_session_is_case_insensitive_and_requires_enrolment():
    H._require_own_session(_Repo(_db(enrolled=True)), _caller(Role.STUDENT),
                           "stu@x.edu", COURSE)
    with pytest.raises(AuthorizationError):
        H._require_own_session(_Repo(_db(enrolled=True)), _caller(Role.STUDENT),
                               "other@x.edu", COURSE)
    with pytest.raises(AuthorizationError):
        H._require_own_session(_Repo(_db(enrolled=True)), _caller(Role.STUDENT), None, COURSE)
    with pytest.raises(AuthorizationError):
        H._require_own_session(_Repo(_db(enrolled=False)), _caller(Role.STUDENT),
                               "stu@x.edu", COURSE)


def test_read_tool_predicate_denies_students_even_when_enrolled(monkeypatch):
    # Students never browse or search course materials (list/versions/search).
    monkeypatch.setattr(H._ca, "course_role", lambda cur, cid, email: "instructor")
    pred_yes = H._require_course_access_pred(_Repo(_db(enrolled=True)))
    pred_no = H._require_course_access_pred(_Repo(_db(enrolled=False)))
    assert pred_yes(_caller(Role.STUDENT), COURSE) is False
    assert pred_no(_caller(Role.STUDENT), COURSE) is False
    assert pred_no(_caller(Role.PLATFORM_ADMIN), COURSE) is True
    assert pred_no(_caller(Role.PROFESSOR, "prof@x.edu"), COURSE) is True


def test_course_reader_denies_enrolled_students():
    # Question bank, graph, course record, assignment list: staff only.
    db = _db(enrolled=True)
    with pytest.raises(H.AuthorizationError):
        H._require_course_reader(_Repo(db), _caller(Role.STUDENT), COURSE)


# ── student case-material gate (TakeExam "View Case") ────────────────────────

class _V:
    def __init__(self, vid="v1", mid="m1", course=COURSE, status="ready"):
        self.material_version_id, self.material_id = vid, mid
        self.course_id, self.status = course, status


class _M:
    def __init__(self, current="v1"):
        self.current_version_id = current


class _MatRepo(_Repo):
    def __init__(self, db, material):
        super().__init__(db)
        self._material = material

    def get_material(self, material_id):
        return self._material


_CASE_Q = "FROM assignment WHERE course_id = %s::uuid AND status <> 'draft'"


def _case_db(enrolled=True, case_assignment=True):
    return _db(enrolled=enrolled, extra={_CASE_Q: [(1,)] if case_assignment else []})


def test_case_material_allowed_for_enrolled_student_with_published_case_assignment():
    db = _case_db()
    H._require_student_case_material(_MatRepo(db, _M()), _caller(Role.STUDENT), _V())
    case_sql = next(c for c in db.sql() if _CASE_Q in c)
    assert "include_case" in case_sql


@pytest.mark.parametrize("db,material,version", [
    (lambda: _case_db(enrolled=False), _M(), _V()),                 # not enrolled
    (lambda: _case_db(case_assignment=False), _M(), _V()),          # no published case assignment
    (lambda: _case_db(), _M(current="v2"), _V()),                   # old (non-current) version
    (lambda: _case_db(), None, _V()),                               # material gone
    (lambda: _case_db(), _M(), _V(status="pending")),               # not ready
    (lambda: _case_db(), _M(), _V(course="garbage")),               # malformed course
])
def test_case_material_denied_otherwise(db, material, version):
    with pytest.raises(H.AuthorizationError):
        H._require_student_case_material(_MatRepo(db(), material), _caller(Role.STUDENT), version)


# ── (b) structural sweep ─────────────────────────────────────────────────────

_COURSE_SCOPED_PARAMS = {
    "course_id", "course_name", "assignment_id", "session_id", "question_id",
    "question_set_id", "material_id", "material_version_id", "version_id",
    "turn_id", "grade_id",
}

# Calls that admit a student only when enrolled / only to their own rows.
_STUDENT_GATES = {
    "_require_course_reader", "_require_assignment_reader",
    "_require_student_enrolled", "_require_own_session",
    "_require_course_access_pred", "_require_student_case_material",
}

# Helpers that reject every non-professor / non-admin before any work.
# _pro_or_admin admits only PROFESSOR or PLATFORM_ADMIN (P-S-5.2 act-as view/test),
# so a student is still rejected up front — it is a staff-only gate like _pro.
_ROLE_ONLY_HELPERS = {"_pro", "_pro_or_admin", "_admin_caller", "_override_transition"}

# Student-reachable, course-scoped routes intentionally NOT calling a student gate.
_ALLOWLIST = {
    # Exam-taking writes: own-session only (exam_session.student_id == caller,
    # verified by test_allowlisted_session_routes_enforce_own_session). The
    # student got the session from ASSIGNMENT_START, which requires enrolment.
    ("POST", R.SESSION_ANSWER),
    ("POST", R.SESSION_ANSWER_AUDIO_URL),
    ("POST", R.SESSION_INTEGRITY),
    ("POST", R.SESSION_COMPLETE),
    # Presign/register: MaterialsApi._require_professor rejects non-professors.
    ("POST", R.REGISTER),
}
# Credential-free demo links: token-scoped, self-authenticating.
_ALLOWLIST_PREFIXES = ("/api/demo/",)


def _all_routes():
    app = FastAPI()
    H._register_routes(app, lambda: {})  # registration never calls deps
    return [r for r in app.routes if isinstance(r, APIRoute)]


def _course_scoped(route) -> bool:
    names = set(re.findall(r"{(\w+)}", route.path))
    for name, param in inspect.signature(route.endpoint).parameters.items():
        names.add(name)
        ann = param.annotation
        if isinstance(ann, type) and hasattr(ann, "model_fields"):
            names |= set(ann.model_fields)
    return bool(names & _COURSE_SCOPED_PARAMS)


def _tree(endpoint):
    return ast.parse(textwrap.dedent(inspect.getsource(endpoint)))


def _call_names(tree):
    out = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            out.add(fn.id if isinstance(fn, ast.Name) else getattr(fn, "attr", None))
    return out


def _is_role_attr(node, *names):
    return isinstance(node, ast.Attribute) and node.attr in names


def _straight_line_statements(tree):
    """Statements every request executes: function bodies, descending into
    try/with blocks but NOT into if/elif branches (a role check in an `elif`
    only rejects some callers, so it isn't an up-front rejection)."""
    def _walk(stmts):
        for s in stmts:
            yield s
            if isinstance(s, (ast.Try, ast.With)):
                yield from _walk(s.body)
            elif isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef)):
                yield from _walk(s.body)
    yield from _walk(tree.body)


def _rejects_non_staff_up_front(tree) -> bool:
    """`if caller.role != Role.PROFESSOR: raise` (or != PLATFORM_ADMIN, or
    `not in (PROFESSOR, PLATFORM_ADMIN)`) with nothing else in the condition, or
    a call to a professor/admin-only caller helper."""
    if _call_names(tree) & _ROLE_ONLY_HELPERS:
        return True
    for node in _straight_line_statements(tree):
        if not (isinstance(node, ast.If) and node.body and isinstance(node.body[0], ast.Raise)):
            continue
        t = node.test
        if not (isinstance(t, ast.Compare) and _is_role_attr(t.left, "role")
                and len(t.ops) == 1):
            continue
        op, comp = t.ops[0], t.comparators[0]
        if isinstance(op, ast.NotEq) and _is_role_attr(comp, "PROFESSOR", "PLATFORM_ADMIN"):
            return True
        if (isinstance(op, ast.NotIn) and isinstance(comp, (ast.Tuple, ast.List))
                and comp.elts
                and all(_is_role_attr(e, "PROFESSOR", "PLATFORM_ADMIN") for e in comp.elts)):
            return True
        # `not in _STAFF_ROLES` — the shared (PROFESSOR, PLATFORM_ADMIN) tuple,
        # pinned to exclude students by test_staff_roles_exclude_students.
        if isinstance(op, ast.NotIn) and isinstance(comp, ast.Name) and comp.id == "_STAFF_ROLES":
            return True
    return False


def _student_reachable_course_routes():
    for route in _all_routes():
        if not _course_scoped(route):
            continue
        tree = _tree(route.endpoint)
        if _rejects_non_staff_up_front(tree):
            continue
        yield route, tree


def _allowlisted(method, path):
    return (method, path) in _ALLOWLIST or path.startswith(_ALLOWLIST_PREFIXES)


def test_every_student_reachable_course_route_calls_a_student_gate():
    missing = []
    for route, tree in _student_reachable_course_routes():
        gated = bool(_call_names(tree) & _STUDENT_GATES)
        for method in route.methods:
            if not gated and not _allowlisted(method, route.path):
                missing.append(f"{method} {route.path}")
    assert not missing, ("student-reachable course routes without an enrolment / "
                         "own-session gate: " + ", ".join(sorted(missing)))


def test_sweep_sees_the_student_routes():
    """Guard the guard: the routes students actually use must be in the sweep."""
    seen = {(m, r.path) for r, _ in _student_reachable_course_routes() for m in r.methods}
    for key in [("GET", R.ASSIGNMENT_GET), ("GET", R.ASSIGNMENT_CASE),
                ("GET", R.ASSIGNMENT_RESULTS), ("POST", R.ASSIGNMENT_START),
                ("GET", R.SESSION_STATUS), ("GET", R.SESSION_STREAM),
                ("GET", R.EVALUATION_GET), ("GET", R.GRADES_SESSION),
                ("GET", R.MATERIAL_VIEW), ("GET", R.ASSIGNMENTS_LIST),
                ("GET", R.COURSE_GET), ("GET", R.QUESTIONS_LIST)]:
        assert key in seen, key


def test_professor_only_routes_are_detected_as_such():
    """E.g. turn audio and grade override reject students up front."""
    by_path = {(m, r.path): r for r in _all_routes() for m in r.methods}
    for key in [("GET", R.TURN_AUDIO), ("POST", R.GRADE_OVERRIDE),
                ("POST", R.ASSIGNMENT_DEMO_LINK)]:
        assert _rejects_non_staff_up_front(_tree(by_path[key].endpoint)), key


def test_allowlist_entries_are_real_routes():
    paths = {(m, r.path) for r in _all_routes() for m in r.methods}
    assert not [k for k in _ALLOWLIST if k not in paths]


def test_allowlisted_session_routes_enforce_own_session():
    by_path = {(m, r.path): r for r in _all_routes() for m in r.methods}
    for key in [("POST", R.SESSION_ANSWER), ("POST", R.SESSION_ANSWER_AUDIO_URL),
                ("POST", R.SESSION_INTEGRITY)]:
        src = inspect.getsource(by_path[key].endpoint)
        assert re.search(r"srow\[\d\] != caller\.user_id:\s*\n\s*raise AuthorizationError", src), key
    src = inspect.getsource(by_path[("POST", R.SESSION_COMPLETE)].endpoint)
    assert "AND student_id = %s" in src and "caller.user_id" in src


# ── (c) end-to-end over HTTP ─────────────────────────────────────────────────

@pytest.fixture
def app_client(monkeypatch):
    state = {"db": _DB()}

    class _Api:
        def caller_for_org(self, user_id, role, org_id):
            return Caller(user_id=user_id, org_id=org_id, role=Role(role))

    monkeypatch.setattr(H.factory, "get_connection_from_pool", lambda _p: state["db"])
    monkeypatch.setattr(H.factory, "return_connection_to_pool", lambda *_: None)
    monkeypatch.setattr(H.factory, "build_api", lambda *a, **k: _Api())
    monkeypatch.setattr(H, "get_text_first", lambda *a, **k: False, raising=False)
    cleanup = []
    monkeypatch.setattr(H, "_cleanup_abandoned_drafts", lambda *a: cleanup.append(a))
    state["cleanup"] = cleanup

    app = FastAPI()
    deps = {"settings": None, "storage": None, "queue": None, "pool": object(),
            "embedder": None}
    H._register_routes(app, lambda: deps)
    return TestClient(app), state


_STU = {"x-org-name": ORG, "x-user-id": STUDENT, "x-role": "student"}


def test_http_assignments_list_is_staff_only(app_client):
    c, state = app_client
    url = R.ASSIGNMENTS_LIST.format(course_id=COURSE)
    for enrolled in (False, True):
        state["db"] = _db(enrolled=enrolled)
        assert c.get(url, headers=_STU).status_code == 403
        assert not any("FROM assignment WHERE course_id" in s for s in state["db"].sql())
    assert state["cleanup"] == []   # a student never triggers the draft purge


def test_http_draft_assignment_is_403_for_enrolled_student(app_client):
    c, state = app_client
    state["db"] = _db(enrolled=True, assignment=("draft",))
    url = R.ASSIGNMENT_GET.format(assignment_id=ASSIGNMENT)
    assert c.get(url, headers=_STU).status_code == 403
    url = R.ASSIGNMENT_CASE.format(assignment_id=ASSIGNMENT)
    assert c.get(url, headers=_STU).status_code == 403


def test_http_course_internals_are_403_for_students_even_when_enrolled(app_client):
    c, state = app_client
    for enrolled in (False, True):
        state["db"] = _db(enrolled=enrolled)
        assert c.get(R.COURSE_GET.format(course_id=COURSE), headers=_STU).status_code == 403
        assert c.get(R.GRAPH_GET.format(course_id=COURSE), headers=_STU).status_code == 403
        assert c.get(R.QUESTIONS_LIST.format(course_id=COURSE), headers=_STU).status_code == 403


def test_http_start_requires_enrolment(app_client):
    c, state = app_client
    state["db"] = _db(enrolled=False, extra={
        "FROM assignment WHERE assignment_id": [
            (ASSIGNMENT, COURSE, "77777777-7777-7777-7777-777777777777", {}, "active", "prof@x.edu")],
    })
    r = c.post(R.ASSIGNMENT_START.format(assignment_id=ASSIGNMENT), headers=_STU)
    assert r.status_code == 403
    assert not any("INSERT INTO exam_session" in s for s in state["db"].sql())


def test_http_evaluation_is_own_only(app_client):
    c, state = app_client
    def _eval(owner):
        return _db(enrolled=True, extra={"FROM evaluation WHERE turn_id": [
            ("e1", TURN, 0.5, "mid", {}, None, owner, "q1", COURSE)]})
    url = R.EVALUATION_GET.format(turn_id=TURN)
    state["db"] = _eval("someone.else@x.edu")
    assert c.get(url, headers=_STU).status_code == 403
    state["db"] = _eval("stu@x.edu")
    assert c.get(url, headers=_STU).status_code == 200


def test_http_session_status_is_own_only(app_client):
    c, state = app_client
    def _sess(owner):
        return _db(enrolled=True, extra={"FROM exam_session WHERE session_id": [
            (SESSION, ASSIGNMENT, owner, COURSE, "active", 0)]})
    url = R.SESSION_STATUS.format(session_id=SESSION)
    state["db"] = _sess("someone.else@x.edu")
    assert c.get(url, headers=_STU).status_code == 403
    state["db"] = _sess("stu@x.edu")       # case-insensitive own-session match
    assert c.get(url, headers=_STU).status_code == 200


def test_http_grades_are_own_only(app_client):
    c, state = app_client
    state["db"] = _db(enrolled=True, extra={"FROM exam_session WHERE session_id": [
        (SESSION, "someone.else@x.edu", ASSIGNMENT, COURSE, "completed")]})
    assert c.get(R.GRADES_SESSION.format(session_id=SESSION), headers=_STU).status_code == 403


def test_staff_roles_exclude_students():
    """The detector above trusts `not in _STAFF_ROLES` as a non-staff rejection."""
    from backend.app import http_app as _H
    assert set(_H._STAFF_ROLES) == {Role.PROFESSOR, Role.PLATFORM_ADMIN}
