"""Student-requested alternate question (practice tests + assignments).

Pins: same-topic sourcing from the concept bank (generation only as fallback);
once per question; exams refused; only the session's own taker; the original
question's turns at that position are marked replaced and its aggregate dropped,
so they stay in the transcript but leave the score.
"""
import json

import pytest

fastapi = pytest.importorskip("fastapi")
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.app import http_app as H  # noqa: E402
from backend.app import routes as R  # noqa: E402
from backend.models import Caller, Role  # noqa: E402

SESSION = "55555555-5555-5555-5555-555555555555"
ASSIGN = "66666666-6666-6666-6666-666666666666"
COURSE = "11111111-1111-1111-1111-111111111111"
ORG = "33333333-3333-3333-3333-333333333333"
QSET = "77777777-7777-7777-7777-777777777777"
Q0 = "aaaaaaaa-0000-0000-0000-000000000000"
Q1 = "aaaaaaaa-0000-0000-0000-000000000001"
STUDENT = "s@x.edu"


def test_pick_alternate_skips_used_questions_case_insensitively():
    bank = ["What is NPV?", "Explain discounting.", "Why does WACC matter?"]
    assert H.pick_alternate_text(bank, ["what is npv?"]) == "Explain discounting."
    assert H.pick_alternate_text(bank, bank) is None
    assert H.pick_alternate_text([], []) is None


class Cur:
    def __init__(self, st):
        self.st, self.calls, self._next = st, [], None

    def execute(self, sql, params=None):
        q = " ".join(sql.split())
        self.calls.append((q, params))
        st = self.st
        if q.startswith("SELECT es.assignment_id, es.student_id"):
            self._next = (ASSIGN, st["owner"], COURSE, st["status"], ORG, QSET, {"difficulty": "balanced"})
        elif "column_name='assignment_type'" in q:
            self._next = (1,)
        elif q.startswith("SELECT assignment_type FROM assignment"):
            self._next = (st["type"],)
        elif q.startswith("SELECT question_overrides"):
            self._next = (st["overrides"],)
        elif q.startswith("SELECT q.question_id, q.text, q.concept_ids, qsm.position"):
            self._rows = [(Q0, "What is NPV?", ["npv"], 0), (Q1, "Define IRR.", ["irr"], 1)]
            self._next = None
        elif "column_name = 'expected_path'" in q:
            self._next = (1,)
        elif q.startswith("UPDATE exam_session SET question_overrides"):
            st["overrides"] = json.loads(params[0])
        elif "FROM course c" in q and "enrollment" in q.lower():
            self._next = (1,) if st["enrolled"] else None
        elif q.startswith("SELECT to_regclass"):
            self._next = (None,)
        else:
            self._next = None

    def fetchone(self):
        return self._next

    def fetchall(self):
        return getattr(self, "_rows", [])

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class Conn:
    def __init__(self, cur):
        self.cur, self.commits = cur, 0

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


GRAPH = {"concepts": [{"id": "npv", "label": "Net present value",
                       "questions": {"application": ["What is NPV?", "Walk me through why NPV discounts future cash flows."]}}]}


@pytest.fixture
def setup(monkeypatch):
    st = {"owner": STUDENT, "status": "active", "type": "practice", "overrides": {},
          "enrolled": True, "generated": 0, "prefilled": []}

    def _conn(_pool):
        st["cur"] = Cur(st)
        return Conn(st["cur"])

    class _Api:
        def caller_for_org(self, user_id, role, org_id):
            return Caller(user_id=user_id, org_id=org_id, role=Role(role))

    def _gen(*a, **k):
        st["generated"] += 1
        return [{"question": "A freshly generated NPV question?", "expected_path": {}}]

    monkeypatch.setattr(H.factory, "get_connection_from_pool", _conn)
    monkeypatch.setattr(H.factory, "return_connection_to_pool", lambda *_: None)
    monkeypatch.setattr(H.factory, "build_api", lambda *a, **k: _Api())
    monkeypatch.setattr(H, "_query_graph_version", lambda *a, **k: st.get("graph", GRAPH))
    monkeypatch.setattr(H, "_build_question_dicts", _gen)
    monkeypatch.setattr(H, "_prefill_session_paths", lambda repo, s, org, rows: st["prefilled"].extend(rows))
    monkeypatch.setattr(H, "_student_enrolled", lambda cur, caller, cid: st["enrolled"])
    app = FastAPI()
    deps = {"settings": None, "storage": None, "queue": None, "pool": object()}
    H._register_delivery(app, lambda: deps)
    return TestClient(app), st


URL = R.SESSION_ALTERNATE.format(session_id=SESSION)
HDRS = {"x-org-name": ORG, "x-user-id": STUDENT, "x-role": "student"}


def _post(c, idx=0, headers=HDRS):
    return c.post(URL, json={"question_index": idx}, headers=headers)


def _sql(st, prefix):
    return [p for q, p in st["cur"].calls if q.startswith(prefix)]


def test_swaps_in_a_same_topic_question_from_the_bank(setup):
    c, st = setup
    r = _post(c)
    assert r.status_code == 200, r.text
    rq = r.json()["replacement_question"]
    assert rq["text"] == "Walk me through why NPV discounts future cash flows."
    assert rq["topic"] == "Net present value" and rq["concept_id"] == "npv"
    assert st["generated"] == 0                      # bank first, no LLM call
    ov = st["overrides"]["0"]
    assert ov["text"] == rq["text"] and ov["replaced_question_id"] == Q0
    assert st["prefilled"] and st["prefilled"][0][0] == ov["question_id"]   # path built


def test_original_turns_are_retired_not_deleted(setup):
    c, st = setup
    _post(c)
    assert _sql(st, "UPDATE session_turn SET replaced = true") == [(SESSION, 0, Q0)]
    assert _sql(st, "DELETE FROM question_eds_aggregate") == [(SESSION, Q0)]
    assert not _sql(st, "DELETE FROM session_turn") and not _sql(st, "DELETE FROM evaluation")


def test_generates_on_the_same_concept_when_the_bank_is_used_up(setup):
    c, st = setup
    st["graph"] = {"concepts": [{"id": "npv", "label": "Net present value",
                                 "questions": {"application": ["What is NPV?"]}}]}
    r = _post(c)
    assert r.status_code == 200, r.text
    assert st["generated"] == 1
    assert r.json()["replacement_question"]["text"] == "A freshly generated NPV question?"


def test_works_on_assignments(setup):
    c, st = setup
    st["type"] = "assignment"
    assert _post(c).status_code == 200


def test_once_per_question(setup):
    c, st = setup
    st["overrides"] = {"0": {"question_id": "x", "text": "t"}}
    r = _post(c)
    assert r.status_code == 400 and "already used" in r.json()["detail"]
    assert _post(c, idx=1).status_code == 200      # a different question still can


def test_refused_on_exams(setup):
    c, st = setup
    st["type"] = "exam"
    r = _post(c)
    assert r.status_code == 400 and "exams" in r.json()["detail"]
    assert not _sql(st, "UPDATE exam_session SET question_overrides")


def test_only_the_sessions_own_taker(setup):
    c, st = setup
    st["owner"] = "someone-else@x.edu"
    assert _post(c).status_code == 403
    assert not _sql(st, "UPDATE exam_session SET question_overrides")


def test_unenrolled_student_refused(setup):
    c, st = setup
    st["enrolled"] = False
    assert _post(c).status_code == 403


def test_inactive_session_refused(setup):
    c, st = setup
    st["status"] = "completed"
    assert _post(c).status_code == 400


def test_unknown_position_refused(setup):
    c, _ = setup
    assert _post(c, idx=7).status_code == 400
