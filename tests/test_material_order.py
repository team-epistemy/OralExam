"""Professor reorder of a course's uploaded materials (UX only).

Pins: PUT COURSE_MATERIALS_ORDER is professor-only + course-member gated,
validates ids (UUID, unique, owned by THIS course), writes sort_order = index in
one statement; the materials list honours the order; and the graph/ingest path
(repo.list_materials) is untouched by it.
"""
import inspect
from pathlib import Path

import pytest

from backend.db.memory import InMemoryRepository
from backend.db.postgres import PostgresRepository
from backend.models import Caller, Material, Role
from backend.tools.materials_tools import MaterialsTools

COURSE = "11111111-1111-1111-1111-111111111111"
OTHER_COURSE = "44444444-4444-4444-4444-444444444444"
ORG = "33333333-3333-3333-3333-333333333333"
M1 = "aaaaaaaa-0000-0000-0000-000000000001"
M2 = "aaaaaaaa-0000-0000-0000-000000000002"
M3 = "aaaaaaaa-0000-0000-0000-000000000003"
FOREIGN = "bbbbbbbb-0000-0000-0000-000000000009"


# ── repository + list ordering (no FastAPI needed) ───────────────────────────

def _mem_repo():
    repo = InMemoryRepository()
    for mid in (M1, M2, M3):
        repo.create_material(Material(material_id=mid, course_id=COURSE, org_id=ORG,
                                      created_by="p@x.edu", display_name=mid[-1]))
    repo.create_material(Material(material_id=FOREIGN, course_id=OTHER_COURSE, org_id=ORG,
                                  created_by="p@x.edu", display_name="f"))
    return repo


def _tools(repo):
    return MaterialsTools(repo, api=None, is_member=lambda caller, cid: True)


_PROF = Caller(user_id="p@x.edu", org_id=ORG, role=Role.PROFESSOR)


def test_list_defaults_to_upload_order_then_follows_saved_order():
    repo = _mem_repo()
    tools = _tools(repo)
    assert [m.material_id for m in tools.list_materials(_PROF, COURSE)] == [M1, M2, M3]
    repo.set_material_display_order(COURSE, [M3, M1, M2])
    assert [m.material_id for m in tools.list_materials(_PROF, COURSE)] == [M3, M1, M2]


def test_never_ordered_materials_list_after_ordered_ones():
    repo = _mem_repo()
    repo.set_material_display_order(COURSE, [M3, M2])
    assert repo.material_display_order(COURSE) == [M3, M2, M1]


def test_set_order_ignores_other_courses_material():
    repo = _mem_repo()
    repo.set_material_display_order(COURSE, [FOREIGN, M2])
    assert repo.get_material(FOREIGN).sort_order is None


def test_graph_path_list_materials_is_not_reordered():
    """repo.list_materials feeds graph/ingest code; it must not sort by sort_order."""
    src = inspect.getsource(PostgresRepository.list_materials)
    assert "sort_order" not in src and "ORDER BY" not in src
    repo = _mem_repo()
    repo.set_material_display_order(COURSE, [M3, M2, M1])
    assert [m.material_id for m in repo.list_materials(COURSE)] == [M1, M2, M3]


class _RecCursor:
    def __init__(self):
        self.calls = []

    def execute(self, sql, params=None):
        self.calls.append((" ".join(sql.split()), params))

    def fetchall(self):
        return []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _RecConn:
    def __init__(self):
        self.cur = _RecCursor()
        self.commits = 0

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


def test_postgres_set_order_is_one_course_scoped_statement():
    conn = _RecConn()
    PostgresRepository(conn).set_material_display_order(COURSE, [M2, M1])
    assert len(conn.cur.calls) == 1
    sql, params = conn.cur.calls[0]
    assert sql.startswith("UPDATE material m SET sort_order = v.ord - 1")
    assert "WITH ORDINALITY" in sql and "m.course_id = %s" in sql
    assert params == ([M2, M1], COURSE)
    assert conn.commits == 1


def test_postgres_display_order_sql():
    conn = _RecConn()
    PostgresRepository(conn).material_display_order(COURSE)
    sql, params = conn.cur.calls[0]
    assert "ORDER BY sort_order NULLS LAST, created_at, material_id" in sql
    assert params == (COURSE,)


def test_migration_031_is_idempotent_and_wired():
    root = Path(__file__).resolve().parents[1]
    sql = (root / "backend/db/migration_031_material_sort_order.sql").read_text()
    assert "ADD COLUMN IF NOT EXISTS sort_order INT" in sql
    assert "migration_031_material_sort_order.sql" in (root / "backend/app/main.py").read_text()


# ── HTTP endpoint ────────────────────────────────────────────────────────────

fastapi = pytest.importorskip("fastapi")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.app import http_app as H  # noqa: E402
from backend.app import routes as R  # noqa: E402


class _Cursor(_RecCursor):
    """Replays the course's material rows for list_materials."""

    def __init__(self, rows):
        super().__init__()
        self._rows = rows

    def fetchall(self):
        return self._rows


class _Conn(_RecConn):
    def __init__(self, rows):
        super().__init__()
        self.cur = _Cursor(rows)


@pytest.fixture
def client(monkeypatch):
    state = {"role": "instructor", "conn": None}
    rows = [(mid, COURSE, ORG, "p@x.edu", mid[-1], None) for mid in (M1, M2, M3)]

    def _get_conn(_pool):
        state["conn"] = _Conn(rows)
        return state["conn"]

    class _Api:
        def caller_for_org(self, user_id, role, org_id):
            return Caller(user_id=user_id, org_id=org_id, role=Role(role))

    monkeypatch.setattr(H.factory, "get_connection_from_pool", _get_conn)
    monkeypatch.setattr(H.factory, "return_connection_to_pool", lambda *_: None)
    monkeypatch.setattr(H.factory, "build_api", lambda *a, **k: _Api())
    monkeypatch.setattr(H._ca, "course_role", lambda cur, cid, email: state["role"])

    app = FastAPI()
    deps = {"settings": None, "storage": None, "queue": None, "pool": object()}
    H._register_course_ops(app, lambda: deps)
    return TestClient(app), state


_HDRS = {"x-org-name": ORG, "x-user-id": "prof@x.edu", "x-role": "professor"}
_URL = R.COURSE_MATERIALS_ORDER.format(course_id=COURSE)


def _updates(state):
    return [c for c in state["conn"].cur.calls if c[0].startswith("UPDATE material")]


def test_member_reorders_and_order_is_written(client):
    c, state = client
    r = c.put(_URL, json={"material_ids": [M3, M1, M2]}, headers=_HDRS)
    assert r.status_code == 200, r.text
    assert r.json() == {"material_ids": [M3, M1, M2]}
    ups = _updates(state)
    assert len(ups) == 1 and ups[0][1] == ([M3, M1, M2], COURSE)


def test_subset_is_allowed(client):
    c, state = client
    r = c.put(_URL, json={"material_ids": [M2, M1]}, headers=_HDRS)
    assert r.status_code == 200


def test_student_is_403(client):
    c, state = client
    r = c.put(_URL, json={"material_ids": [M1]}, headers={**_HDRS, "x-role": "student"})
    assert r.status_code == 403
    assert state["conn"] is None or not _updates(state)


def test_non_member_professor_is_403(client):
    c, state = client
    state["role"] = None
    r = c.put(_URL, json={"material_ids": [M1]}, headers=_HDRS)
    assert r.status_code == 403
    assert not _updates(state)


def test_malformed_course_id_is_403(client):
    c, state = client
    r = c.put(R.COURSE_MATERIALS_ORDER.format(course_id="nope"),
              json={"material_ids": [M1]}, headers=_HDRS)
    assert r.status_code == 403


@pytest.mark.parametrize("ids", [
    ["not-a-uuid"],
    [M1, M1],               # duplicate
    [M1, FOREIGN],          # another course's material
])
def test_invalid_ids_are_400_and_nothing_written(client, ids):
    c, state = client
    r = c.put(_URL, json={"material_ids": ids}, headers=_HDRS)
    assert r.status_code == 400, r.text
    assert not _updates(state)


def test_empty_list_rejected(client):
    c, _ = client
    assert c.put(_URL, json={"material_ids": []}, headers=_HDRS).status_code == 422


def test_route_exposed_in_frontend_config():
    assert R.frontend_config()["routes"]["courseMaterialsOrder"] == R.COURSE_MATERIALS_ORDER
