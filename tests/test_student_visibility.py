"""A student sees only courses/assignments they are enrolled in.

Regression: an empty roster used to mean "open to the whole org", so every
student saw every course any professor created. These tests pin the SQL gate
(the queries are raw SQL, so a recording cursor stands in for Postgres)."""
import pytest

pytest.importorskip("fastapi")  # http_app imports fastapi at module load; CI runs lean deps
from backend.app.http_app import (  # noqa: E402
    _enrolled_sql, _query_student_courses, _query_student_assignments,
    _query_exam_results, _withhold_unreleased,
)


class _Cursor:
    """Records executed SQL/params; replays canned rows in order."""

    def __init__(self, rows):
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


class _Repo:
    def __init__(self, rows):
        self.cursor_obj = _Cursor(rows)
        self.conn = self

    def cursor(self):
        return self.cursor_obj

    def commit(self):
        pass


def test_enrolled_sql_requires_enrolment_from_either_table():
    sql = _enrolled_sql("c.course_id")
    assert "NOT EXISTS" not in sql                    # no open-to-everyone escape
    assert "FROM enrollment e" in sql                 # email-keyed roster mirror
    assert "FROM auth.enrollment ae" in sql           # authoritative auth-side
    assert sql.count("%s") == 2                       # one email per branch


def test_student_courses_gated_and_email_lowercased():
    # rows: to_regclass probe (table present), then the course rows
    repo = _Repo([("enrollment",), [("c1", "CS101")]])
    out = _query_student_courses(repo, "org1", "  Uthira2@Gmail.com ")
    assert out == [{"course_id": "c1", "course_name": "CS101"}]
    sql, params = repo.cursor_obj.calls[-1]
    assert "NOT EXISTS" not in sql
    assert params == ("org1", "uthira2@gmail.com", "uthira2@gmail.com")


def test_student_assignments_gated_by_enrolment():
    repo = _Repo([("enrollment",), None, []])  # regclass, assignment_type probe, rows
    assert _query_student_assignments(repo, "org1", "uthira2@gmail.com") == []
    sql, params = repo.cursor_obj.calls[-1]
    assert "NOT EXISTS" not in sql
    # (completed email, grade email, org, roster email, auth email)
    assert params == ("uthira2@gmail.com",) * 2 + ("org1",) + ("uthira2@gmail.com",) * 2


def test_student_assignments_report_grade_status_not_score():
    """The card needs Completed / Awaiting grade / Graded — never the number."""
    row = ("a1", "Midterm", "active", {"max_questions": 5}, None, "CS101", "c1",
           "exam", True, "released")
    repo = _Repo([("enrollment",), None, [row]])
    out = _query_student_assignments(repo, "org1", "uthira2@gmail.com")
    assert out[0]["completed"] is True and out[0]["grade_status"] == "released"
    assert "final_score" not in out[0] and "score" not in out[0]
    sql, _ = repo.cursor_obj.calls[-1]
    assert "SELECT g.status FROM" in sql and "JOIN grade g" in sql and "final_score" not in sql


def test_unknown_student_email_matches_nothing():
    repo = _Repo([("enrollment",), []])
    assert _query_student_courses(repo, "org1", "") == []


# ── Results: the draft EDS is not a mark ────────────────────────────────────

def _results_rows(grade_row, assignment_type):
    """Row queue for _query_exam_results: session, turns, grade, type probes."""
    turn = ("q1", "Explain X", "because Y", 0.8, {"feedback": "good"},
            {"node_score": 0.8, "edge_score": 0.0, "r_gate": 1.0, "gen_score": 0.5},
            ["concept-x"])   # 7th col: q.concept_ids (focus_areas / S-C-5.3)
    # trailing None → the course_id/org_id lookup for focus_areas finds no row,
    # so it falls back to raw concept ids without needing a graph.
    # ({},) is the assignment-config row (P-Q hint-ladder tuning; empty → defaults).
    return [("s1", "completed", None), [turn], ({},), grade_row, ("1",), (assignment_type,), None]


def test_student_sees_no_score_until_the_professor_releases_it():
    repo = _Repo(_results_rows(None, "exam"))           # taken, never graded
    out = _query_exam_results(repo, "a1", "stud@x.edu", for_student=True)
    assert out["grade_released"] is False
    assert out["score"] is None and out["components"] is None
    assert "score" not in out["question_results"][0]    # no per-question EDS either
    assert "release" in out["feedback"].lower()


def test_pending_grade_is_still_withheld_from_the_student():
    repo = _Repo(_results_rows((0.84, {}, "pending"), "assignment"))
    assert _query_exam_results(repo, "a1", "stud@x.edu", for_student=True)["score"] is None


def test_released_grade_shows_the_professors_score():
    repo = _Repo(_results_rows((0.84, {"overall_comment": "Nice"}, "released"), "exam"))
    out = _query_exam_results(repo, "a1", "stud@x.edu", for_student=True)
    assert out["grade_released"] is True and out["score"] == 84
    assert out["feedback"] == "Nice"


def test_practice_results_are_exempt_eds_is_all_they_have():
    repo = _Repo(_results_rows(None, "practice"))
    out = _query_exam_results(repo, "a1", "stud@x.edu", for_student=True)
    assert out["grade_released"] is True and out["score"] == 80


def test_professor_still_sees_the_draft_eds():
    repo = _Repo(_results_rows(None, "exam"))
    out = _query_exam_results(repo, "a1", "stud@x.edu", for_student=False)
    assert out["score"] == 80 and out["question_results"][0]["score"] == 80


def test_withhold_keeps_the_students_own_answers():
    out = _withhold_unreleased({
        "score": 80, "components": {"node_score": 1.0}, "feedback": "EDS 80/100",
        "question_results": [{"question_id": "q1", "question_text": "Explain X",
                              "answer": "because Y", "score": 80, "feedback": "good"}],
    })
    q = out["question_results"][0]
    assert q["answer"] == "because Y" and q["question_text"] == "Explain X"
    assert "score" not in q and "feedback" not in q


def test_one_questions_probe_turns_collapse_to_a_single_result():
    """A question with several probe turns is ONE result, scored by its final
    (cumulative) EDS — not repeated per turn, and not averaged across turns."""
    comp = {"node_score": 0.8, "edge_score": 0.0, "r_gate": 1.0, "gen_score": 0.5}
    t1 = ("q1", "Explain X", "a1", 0.4, {"feedback": "go deeper"}, comp, ["c"], False)
    t2 = ("q1", "Explain X", "a2", 0.8, {"feedback": "better"}, comp, ["c"], False)
    rows = [("s1", "completed", None), [t1, t2], ({},), None, ("1",), ("practice",), None]
    out = _query_exam_results(_Repo(rows), "a1", "stud@x.edu", for_student=True)
    qr = out["question_results"]
    assert len(qr) == 1                       # not two rows for the same prompt
    assert qr[0]["score"] == 80               # final cumulative EDS, not (40+80)/2 = 60
    assert out["score"] == 80                 # overall averages per-question, not per-turn
    # Full exchange preserved for the transcript, in order.
    assert [(e["role"], e["text"]) for e in qr[0]["exchange"]] == [
        ("student", "a1"), ("evaluator", "go deeper"),
        ("student", "a2"), ("evaluator", "better")]


def test_hint_turns_apply_the_eds_penalty():
    """A graded hint on a question costs a little EDS (P-Q hint ladder): the final
    score is the question's max coverage minus the capped hint penalty."""
    comp = {"node_score": 0.8, "edge_score": 0.0, "r_gate": 1.0, "gen_score": 0.5}
    # Two turns on one question: a hint nudge, then the full answer.
    hint = ("q1", "Explain X", "a1", 0.4, {"feedback": "nudge", "hint": True}, comp, ["c"], False)
    final = ("q1", "Explain X", "a2", 0.8, {"feedback": "good"}, comp, ["c"], False)
    rows = [("s1", "completed", None), [hint, final], ({},), None, ("1",), ("practice",), None]
    out = _query_exam_results(_Repo(rows), "a1", "stud@x.edu", for_student=True)
    # max coverage 0.8 → 80, minus 5 for the single hint → 75.
    assert out["question_results"][0]["score"] == 75
    assert out["score"] == 75


def test_hint_penalty_honors_per_assignment_tuning():
    """The professor's hint_penalty knob (in the assignment config) overrides the default."""
    comp = {"node_score": 0.8, "edge_score": 0.0, "r_gate": 1.0, "gen_score": 0.5}
    hint = ("q1", "Explain X", "a1", 0.4, {"feedback": "nudge", "hint": True}, comp, ["c"], False)
    final = ("q1", "Explain X", "a2", 0.8, {"feedback": "good"}, comp, ["c"], False)
    # config row sets a steeper 0.10 penalty per rung → 80 − 10 = 70.
    rows = [("s1", "completed", None), [hint, final],
            ({"hint_penalty": 0.10, "max_hint_rungs": 2},), None, ("1",), ("practice",), None]
    out = _query_exam_results(_Repo(rows), "a1", "stud@x.edu", for_student=True)
    assert out["question_results"][0]["score"] == 70


def test_replaced_turns_are_shown_but_left_out_of_the_score():
    """A question swapped for an alternate: its old turn stays in the transcript
    (marked replaced) but the score averages only the alternate's turns."""
    comp = {"node_score": 0.8, "edge_score": 0.0, "r_gate": 1.0, "gen_score": 0.5}
    old = ("q-old", "Original", "I don't know", 0.0, {"feedback": ""}, None, ["c"], True)
    new = ("q-alt", "Alternate", "because Y", 0.8, {"feedback": "good"}, comp, ["c"], False)
    rows = [("s1", "completed", None), [old, new], ({},), None, ("1",), ("practice",), None]
    out = _query_exam_results(_Repo(rows), "a1", "stud@x.edu", for_student=True)
    assert [q["replaced"] for q in out["question_results"]] == [True, False]
    assert out["total_questions"] == 1 and out["questions_answered"] == 1
    assert out["score"] == 80
