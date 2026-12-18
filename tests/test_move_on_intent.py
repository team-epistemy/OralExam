"""Behavioral tests for model-driven move-on intent in the demo answer flow.

When the eval model flags `move_on_intent` (the student asked to advance, in any
language), the turn must ADVANCE (move_on=True, no score, no offer) instead of
re-evaluating the utterance and re-issuing the "Do you want to move on?" offer,
which caused the demo to loop forever.

Imports http_app, so it sets the one required env var first and skips cleanly if
the heavier deps are unavailable (lean CI).
"""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app import http_app
except Exception as exc:  # pragma: no cover - lean CI without fastapi etc.
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)

from backend.app.followup import MOVE_ON_ACK_LINE


class _FakeCursor:
    """Keyword-dispatch fake: returns canned rows based on the SQL just executed."""
    def __init__(self, question_row):
        self.question_row = question_row
        self.executed = []
        self._last = ""

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self._last = sql
        self.executed.append(sql)

    def fetchone(self):
        s = self._last
        if "SELECT q.question_id" in s:
            return self.question_row
        if "COUNT(*)" in s:
            return (0,)
        if "RETURNING turn_id" in s:
            return ("11111111-1111-1111-1111-111111111111",)
        return None

    def fetchall(self):
        return []


class _FakeConn:
    def __init__(self, cur):
        self._cur = cur

    def cursor(self):
        return self._cur

    def commit(self):
        pass

    def rollback(self):
        pass


class _FakeRepo:
    def __init__(self, cur):
        self.conn = _FakeConn(cur)


def _run(monkeypatch, parsed, answer="let's move on to the next question"):
    # expected_path {} → legacy (no-EDS) prompt path, no DB override lookups.
    qrow = ("22222222-2222-2222-2222-222222222222", "What is net present value?", [], {})
    cur = _FakeCursor(qrow)
    repo = _FakeRepo(cur)
    monkeypatch.setattr(http_app, "_generate_expected_path", lambda *a, **k: {})
    monkeypatch.setattr(http_app, "call_bedrock", lambda *a, **k: parsed)
    result = http_app._demo_answer_turn(
        repo, object(), "org", "course", "stu", "sess", "qset", 0, answer)
    return result, cur


def test_move_on_intent_advances_and_does_not_loop(monkeypatch):
    parsed = {"move_on_intent": True, "answered": False, "adequate": False,
              "feedback": "", "probe": ""}
    result, cur = _run(monkeypatch, parsed)
    # Advances (the frontend advances on move_on=True) ...
    assert result["move_on"] is True
    assert result["probe"] == MOVE_ON_ACK_LINE
    # ... does NOT re-offer (the loop) ...
    assert not result.get("offer_move_on")
    # ... and is unscored: no evaluation row written.
    assert not any("INSERT INTO evaluation" in s for s in cur.executed)


def test_move_on_intent_works_in_another_language(monkeypatch):
    # The model (mocked here) is what detects intent across languages; the flow
    # must honor the flag regardless of the answer text's language.
    parsed = {"move_on_intent": True, "answered": False, "adequate": False,
              "feedback": "", "probe": ""}
    result, _ = _run(monkeypatch, parsed, answer="pasemos a la siguiente pregunta")
    assert result["move_on"] is True


def test_normal_answer_is_not_treated_as_move_on(monkeypatch):
    parsed = {"move_on_intent": False, "answered": True, "adequate": True,
              "feedback": "solid", "probe": ""}
    result, _ = _run(monkeypatch, parsed)
    assert not result.get("move_on")


def _run_model_down(monkeypatch, answer):
    """Same as _run, but the eval model call raises → heuristic + keyword fail-safe."""
    qrow = ("22222222-2222-2222-2222-222222222222", "What is net present value?", [], {})
    cur = _FakeCursor(qrow)
    repo = _FakeRepo(cur)
    monkeypatch.setattr(http_app, "_generate_expected_path", lambda *a, **k: {})

    def _boom(*a, **k):
        raise RuntimeError("bedrock unavailable")
    monkeypatch.setattr(http_app, "call_bedrock", _boom)
    return http_app._demo_answer_turn(
        repo, object(), "org", "course", "stu", "sess", "qset", 0, answer)


def test_failsafe_advances_english_move_on_when_model_down(monkeypatch):
    # Model unavailable: the English keyword fail-safe must still catch an explicit
    # request and advance, so the loop can't return on the degraded path.
    result = _run_model_down(monkeypatch, "can we move on to the next question")
    assert result["move_on"] is True
    assert result["probe"] == MOVE_ON_ACK_LINE


def test_failsafe_is_english_only_when_model_down(monkeypatch):
    # Documented limitation: with the model down, the fail-safe is English-only, so a
    # non-English request is NOT caught (the normal, model-driven path handles those).
    result = _run_model_down(monkeypatch, "pasemos a la siguiente pregunta")
    assert not result.get("move_on")
