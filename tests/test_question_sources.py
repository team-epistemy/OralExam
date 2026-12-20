"""Question provenance (professor-only): file name + slide/page for a question.

Pinned here:
  (a) locator formatting — slide vs page vs range vs missing (never invented);
  (b) the batched mapping: chunk ids -> file + locator, else concept -> file only,
      with a bounded number of queries regardless of question count;
  (c) generation-path plumbing: cited excerpt tags -> chunk ids;
  (d) payload exposure: professors get sources, a student reading their own
      released grade does not.
"""
import pytest

from backend.app import question_sources as QS

MV_PPT = "aaaaaaaa-0000-0000-0000-000000000001"
MV_PDF = "aaaaaaaa-0000-0000-0000-000000000002"
C1 = "cccccccc-0000-0000-0000-000000000001"
C2 = "cccccccc-0000-0000-0000-000000000002"
C3 = "cccccccc-0000-0000-0000-000000000003"
C4 = "cccccccc-0000-0000-0000-000000000004"
COURSE = "11111111-1111-1111-1111-111111111111"


# ── (a) locator formatting ───────────────────────────────────────────────────

@pytest.mark.parametrize("positions, expected", [
    ([{"slide_no": 12}], "Slide 12"),
    ([{"slide_no": 12, "heading_path": ["Intro"]}, {"slide_no": 12}], "Slide 12"),
    ([{"page_no": 4}], "Page 4"),
    ([{"page_no": 5}, {"page_no": 4}], "Pages 4\u20135"),
    ([{"page_no": 3}, {"page_no": 4}, {"page_no": 5}, {"page_no": 9}], "Pages 3\u20135, 9"),
    ([{"slide_no": 2}, {"slide_no": 7}], "Slides 2, 7"),
    (['{"page_no": 8}'], "Page 8"),              # JSON-text position tolerated
    ([{"heading_path": ["Methods"]}], None),     # DOCX/Markdown: no page -> None
    ([{}], None),
    ([], None),
    (None, None),
    ([{"page_no": 0}, {"page_no": True}, {"page_no": "3"}], None),   # junk ignored
])
def test_format_locator(positions, expected):
    assert QS.format_locator(positions) == expected


def test_chunk_ids_of_accepts_ids_dicts_and_json_and_drops_junk():
    assert QS.chunk_ids_of([C1, {"chunk_id": C2}, "not-a-uuid", "", C1]) == [C1, C2]
    assert QS.chunk_ids_of(f'["{C3}"]') == [C3]
    assert QS.chunk_ids_of(None) == []
    assert QS.chunk_ids_of("[]") == []


# ── (b) batched mapping ──────────────────────────────────────────────────────

class _Cur:
    def __init__(self, chunks=(), concepts=(), has_cc=True):
        self.chunks, self.concepts, self.has_cc = list(chunks), list(concepts), has_cc
        self.calls = []
        self._rows = []

    def execute(self, sql, params=None):
        flat = " ".join(sql.split())
        self.calls.append((flat, params))
        if "FROM chunk c" in flat:
            wanted = set(params[0])
            self._rows = [r for r in self.chunks if r[0] in wanted]
        elif "to_regclass('public.course_concept')" in flat:
            self._rows = [("course_concept",) if self.has_cc else (None,)]
        elif "FROM course_concept cc" in flat:
            self._rows = list(self.concepts)
        else:
            self._rows = []

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


_CHUNKS = [
    (C1, MV_PPT, {"slide_no": 12}, "Lecture3.pptx", "pptx"),
    (C2, MV_PPT, {"slide_no": 13}, "Lecture3.pptx", "pptx"),
    (C3, MV_PDF, '{"page_no": 4}', "Reading.pdf", "pdf"),
]
_CONCEPTS = [
    ("Supply Curve", MV_PDF, "Reading.pdf", "pdf"),
    ("Supply Curve", MV_PPT, "Lecture3.pptx", "pptx"),
    ("Elasticity", MV_PDF, "Reading.pdf", "pdf"),
]


def test_chunk_provenance_groups_by_file_in_citation_order():
    cur = _Cur(chunks=_CHUNKS)
    out = QS.resolve_sources(cur, COURSE, {"q": {"source_chunks": [C3, C1, C2]}})
    assert out["q"] == [
        {"file_name": "Reading.pdf", "material_version_id": MV_PDF,
         "source_type": "pdf", "locator": "Page 4"},
        {"file_name": "Lecture3.pptx", "material_version_id": MV_PPT,
         "source_type": "pptx", "locator": "Slides 12\u201313"},
    ]


def test_concept_fallback_names_files_without_a_page():
    cur = _Cur(concepts=_CONCEPTS)
    out = QS.resolve_sources(cur, COURSE, {
        "slugged": {"source_chunks": [], "concept_ids": ["supply-curve"]},
        "label": {"source_chunks": [], "concept_ids": ["elasticity"]},
        "none": {"source_chunks": [], "concept_ids": ["unknown-concept"]},
        "empty": {"source_chunks": [], "concept_ids": []},
    })
    assert [s["file_name"] for s in out["slugged"]] == ["Reading.pdf", "Lecture3.pptx"]
    assert all(s["locator"] is None for s in out["slugged"])
    assert [s["file_name"] for s in out["label"]] == ["Reading.pdf"]
    assert out["none"] == [] and out["empty"] == []


def test_deleted_chunks_fall_back_to_concept_sources():
    cur = _Cur(chunks=[], concepts=_CONCEPTS)
    out = QS.resolve_sources(cur, COURSE, {"q": {"source_chunks": [C4], "concept_ids": ["Elasticity"]}})
    assert out["q"][0]["file_name"] == "Reading.pdf" and out["q"][0]["locator"] is None


def test_chunk_provenance_wins_over_concepts():
    cur = _Cur(chunks=_CHUNKS, concepts=_CONCEPTS)
    out = QS.resolve_sources(cur, COURSE, {"q": {"source_chunks": [C1], "concept_ids": ["Elasticity"]}})
    assert out["q"] == [{"file_name": "Lecture3.pptx", "material_version_id": MV_PPT,
                         "source_type": "pptx", "locator": "Slide 12"}]
    assert not any("course_concept" in s for s, _ in cur.calls)


def test_lookups_are_batched_not_per_question():
    cur = _Cur(chunks=_CHUNKS, concepts=_CONCEPTS)
    qs = {i: {"source_chunks": [C1, C3] if i % 2 else [], "concept_ids": ["Elasticity"]}
          for i in range(50)}
    out = QS.resolve_sources(cur, COURSE, qs)
    assert len(out) == 50
    assert len(cur.calls) <= 3      # chunk join + regclass guard + concept join
    chunk_q = [p for s, p in cur.calls if "FROM chunk c" in s]
    assert len(chunk_q) == 1 and sorted(chunk_q[0][0]) == sorted([C1, C3])


def test_no_provenance_means_no_queries():
    cur = _Cur()
    out = QS.resolve_sources(cur, COURSE, {"q": {"source_chunks": [], "concept_ids": []}})
    assert out == {"q": []} and cur.calls == []


def test_missing_course_concept_table_degrades_to_empty():
    cur = _Cur(concepts=_CONCEPTS, has_cc=False)
    out = QS.resolve_sources(cur, COURSE, {"q": {"concept_ids": ["Elasticity"]}})
    assert out == {"q": []}


def test_attach_sources_uses_scalar_concept_id_for_builder_questions():
    cur = _Cur(concepts=_CONCEPTS)
    items = [{"topic": "Elasticity", "concept_id": "elasticity", "q": "Why?"},
             {"topic": "General", "concept_id": "", "q": "Custom"}]
    QS.attach_sources(cur, COURSE, items)
    assert items[0]["sources"][0]["file_name"] == "Reading.pdf"
    assert items[1]["sources"] == []


# ── (c) generation path: cited tags -> chunk ids ─────────────────────────────

def test_map_cited_sources():
    ids = [C1, C2, C3]
    assert QS.map_cited_sources(["S3", "S1", "s1", "[S2]"], ids) == [C3, C1, C2]
    assert QS.map_cited_sources(["S9", "S0", "nonsense", None], ids) == []
    assert QS.map_cited_sources("S2", ids) == [C2]
    assert QS.map_cited_sources(None, ids) == []


def test_build_question_dicts_tags_excerpts_and_maps_citations(monkeypatch):
    pytest.importorskip("fastapi")
    from backend.app import http_app as H
    seen = {}

    def fake_bedrock(settings, system, user, **kw):
        seen["user"] = user
        return {"questions": [{"question": "Why does supply slope up?", "topic": "Supply",
                               "concept_ids": ["Supply Curve"], "sources": ["S2"]}]}

    monkeypatch.setattr(H, "call_bedrock", fake_bedrock)
    out = H._build_question_dicts(None, concepts=[], chunks=["one", "two"],
                                  difficulty="balanced", domain="econ", count=1,
                                  chunk_ids=[C1, C2])
    assert "[S1]\none" in seen["user"] and "[S2]\ntwo" in seen["user"]
    assert out[0]["source_chunks"] == [C2]

    # Without ids the prompt is unchanged (no tags) and nothing is cited.
    out = H._build_question_dicts(None, concepts=[], chunks=["one"],
                                  difficulty="balanced", domain="econ", count=1)
    assert "[S1]" not in seen["user"] and out[0]["source_chunks"] == []


# ── (d) exposure: professor yes, student no ──────────────────────────────────

def _grades_db(G):
    """Fake DB for GET /api/grades/{session}: one evaluated turn on a question
    whose source_chunks cite a slide, plus the chunk join."""
    eval_row = ("t1", 0.6, "medium", {"feedback": "ok"}, {}, 0, 0, "answer",
                "Why?", ["elasticity"], [C1])
    return G._DB({
        "FROM exam_session WHERE session_id": [
            (G.SESSION, G.STUDENT.lower(), G.ASSIGNMENT, G.COURSE, "completed")],
        "FROM grade WHERE session_id": [
            ("g1", 0.6, {}, "released", None)],
        "FROM evaluation e": [eval_row],
        "FROM chunk c": [(C1, MV_PPT, {"slide_no": 12}, "Lecture3.pptx", "pptx")],
        "to_regclass('public.enrollment')": [("enrollment",)],
        "SELECT 1 FROM course c WHERE c.course_id = %s::uuid": [(1,)],
    })


def test_http_grades_sources_professor_only(monkeypatch):
    pytest.importorskip("fastapi")
    from tests import test_student_course_gates as G
    from backend.app import http_app as H
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.models import Caller, Role

    state = {"db": None}

    class _Api:
        def caller_for_org(self, user_id, role, org_id):
            return Caller(user_id=user_id, org_id=org_id, role=Role(role))

    monkeypatch.setattr(H.factory, "get_connection_from_pool", lambda _p: state["db"])
    monkeypatch.setattr(H.factory, "return_connection_to_pool", lambda *_: None)
    monkeypatch.setattr(H.factory, "build_api", lambda *a, **k: _Api())
    monkeypatch.setattr(H, "_require_course_access", lambda *a, **k: G.COURSE)
    monkeypatch.setattr(H, "_assignment_is_practice", lambda *a, **k: False)
    app = FastAPI()
    H._register_routes(app, lambda: {"settings": None, "storage": None, "queue": None,
                                     "pool": object(), "embedder": None})
    c = TestClient(app)
    url = G.R.GRADES_SESSION.format(session_id=G.SESSION)

    state["db"] = _grades_db(G)
    prof = c.get(url, headers={"x-org-name": G.ORG, "x-user-id": "prof@x.edu", "x-role": "professor"})
    assert prof.status_code == 200, prof.text
    ev = prof.json()["evaluations"][0]
    assert ev["question_sources"] == [{"file_name": "Lecture3.pptx", "material_version_id": MV_PPT,
                                       "source_type": "pptx", "locator": "Slide 12"}]

    state["db"] = _grades_db(G)
    stu = c.get(url, headers={"x-org-name": G.ORG, "x-user-id": G.STUDENT, "x-role": "student"})
    assert stu.status_code == 200, stu.text
    body = stu.text
    assert "question_sources" not in body and "Lecture3.pptx" not in body
    assert not any("FROM chunk c" in s for s in state["db"].sql())
