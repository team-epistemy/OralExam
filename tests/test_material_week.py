"""Professor-assigned course week for uploaded materials (0–30, default 0).

Pins: PUT MATERIAL_WEEK is professor-only + course-member gated, validates the
range, writes one UPDATE; the materials list reports each material's week; and
migration_036 is idempotent and wired.
"""
from pathlib import Path

import pytest

from backend.db.memory import InMemoryRepository
from backend.db.postgres import PostgresRepository
from backend.models import Caller, Material, Role
from backend.tools.materials_tools import MaterialsTools

COURSE = "11111111-1111-1111-1111-111111111111"
ORG = "33333333-3333-3333-3333-333333333333"
M1 = "aaaaaaaa-0000-0000-0000-000000000001"
M2 = "aaaaaaaa-0000-0000-0000-000000000002"
_PROF = Caller(user_id="p@x.edu", org_id=ORG, role=Role.PROFESSOR)


def _mem_repo():
    repo = InMemoryRepository()
    for mid in (M1, M2):
        repo.create_material(Material(material_id=mid, course_id=COURSE, org_id=ORG,
                                      created_by="p@x.edu", display_name=mid[-1]))
    return repo


def test_unassigned_materials_are_week_0():
    tools = MaterialsTools(_mem_repo(), api=None, is_member=lambda c, cid: True)
    assert [m.week for m in tools.list_materials(_PROF, COURSE)] == [0, 0]


def test_assigned_week_is_listed():
    repo = _mem_repo()
    repo.set_material_week(M2, 30)
    tools = MaterialsTools(repo, api=None, is_member=lambda c, cid: True)
    assert {m.material_id: m.week for m in tools.list_materials(_PROF, COURSE)} == {M1: 0, M2: 30}


@pytest.mark.parametrize("bad", [-1, 31])
def test_material_model_rejects_out_of_range_week(bad):
    with pytest.raises(Exception):
        Material(course_id=COURSE, org_id=ORG, created_by="p", display_name="d", week=bad)


class _Cur:
    def __init__(self, one=None):
        self.calls, self._one = [], one

    def execute(self, sql, params=None):
        self.calls.append((" ".join(sql.split()), params))

    def fetchone(self):
        return self._one

    def fetchall(self):
        return []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _Conn:
    def __init__(self, one=None):
        self.cur, self.commits = _Cur(one), 0

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


def test_postgres_set_week_is_one_update():
    conn = _Conn()
    PostgresRepository(conn).set_material_week(M1, 7)
    assert conn.cur.calls == [("UPDATE material SET week = %s, updated_at = NOW() WHERE material_id = %s", (7, M1))]
    assert conn.commits == 1


def test_migration_036_is_idempotent_range_checked_and_wired():
    root = Path(__file__).resolve().parents[1]
    sql = (root / "backend/db/migration_036_material_week.sql").read_text()
    assert "ADD COLUMN IF NOT EXISTS week INT NOT NULL DEFAULT 0" in sql
    assert "CHECK (week BETWEEN 0 AND 30)" in sql and "IF NOT EXISTS" in sql
    assert "migration_036_material_week.sql" in (root / "backend/app/main.py").read_text()


# ── HTTP endpoint ────────────────────────────────────────────────────────────

fastapi = pytest.importorskip("fastapi")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.app import http_app as H  # noqa: E402
from backend.app import routes as R  # noqa: E402


@pytest.fixture
def client(monkeypatch):
    state = {"role": "instructor", "conn": None}
    row = (M1, COURSE, ORG, "p@x.edu", "doc", None, None)

    def _get_conn(_pool):
        state["conn"] = _Conn(row)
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
_URL = R.MATERIAL_WEEK.format(material_id=M1)


def _updates(state):
    return [c for c in state["conn"].cur.calls if c[0].startswith("UPDATE material SET week")]


@pytest.mark.parametrize("week", [0, 12, 30])
def test_member_sets_week(client, week):
    c, state = client
    r = c.put(_URL, json={"week": week}, headers=_HDRS)
    assert r.status_code == 200, r.text
    assert r.json() == {"material_id": M1, "week": week}
    assert [u[1] for u in _updates(state)] == [(week, M1)]


@pytest.mark.parametrize("week", [-1, 31, "x"])
def test_out_of_range_week_rejected(client, week):
    c, _ = client
    assert c.put(_URL, json={"week": week}, headers=_HDRS).status_code == 422


def test_student_cannot_set_week(client):
    c, state = client
    r = c.put(_URL, json={"week": 3}, headers={**_HDRS, "x-role": "student"})
    assert r.status_code == 403
    assert not state["conn"] or not _updates(state)


def test_non_member_cannot_set_week(client):
    c, state = client
    state["role"] = None
    assert c.put(_URL, json={"week": 3}, headers=_HDRS).status_code == 403
    assert not _updates(state)
