"""S-C-2.4 — answer-handling robustness (Sprint 1 verification).

The required behavior: a non-answer, then silence, then an answer in another
language must EACH be handled with a redirect and without stalling or crashing.
The underlying logic (clarify detection, non-answer-streak → offer-move-on,
model-driven move-on in any language) already shipped; these tests pin it down.

Exercises the demo answer turn with the eval model mocked, so no network/LLM.
"""
import os
os.environ.setdefault("EPISTEMY_ACCOUNT", "000000000000")

import pytest

try:
    from backend.app import http_app
except Exception as exc:  # pragma: no cover - lean CI without fastapi etc.
    pytest.skip(f"http_app unavailable: {exc}", allow_module_level=True)

from backend.app.followup import OFFER_MOVE_ON_LINE, MOVE_ON_ACK_LINE


class _FakeCursor:
    """Canned-row fake. `prior_nonanswers` controls the non-answer-streak query so
    we can drive the 'offer to move on' redirect."""
    def __init__(self, question_row, prior_nonanswers=0):
        self.question_row = question_row
        self.prior_nonanswers = prior_nonanswers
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
        # The non-answer-streak query reads e.raw_llm_output rows (most-recent-first).
        if "e.raw_llm_output" in self._last:
            return [({"answered": False},)] * self.prior_nonanswers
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


def _answer(monkeypatch, parsed, answer, prior_nonanswers=0):
    """Run one demo answer turn (legacy no-EDS path) with the model mocked."""
    qrow = ("22222222-2222-2222-2222-222222222222", "What is net present value?", [], {})
    cur = _FakeCursor(qrow, prior_nonanswers=prior_nonanswers)
    repo = _FakeRepo(cur)
    monkeypatch.setattr(http_app, "_generate_expected_path", lambda *a, **k: {})
    monkeypatch.setattr(http_app, "call_bedrock", lambda *a, **k: parsed)
    result = http_app._demo_answer_turn(
        repo, object(), "org", "course", "stu", "sess", "qset", 0, answer)
    return result, cur


# ── 1. Non-answer ───────────────────────────────────────────────────────────
def test_first_nonanswer_gets_a_scaffolding_probe_not_a_dead_end(monkeypatch):
    """A first non-answer is redirected with the examiner's probe, no crash, no loop."""
    parsed = {"move_on_intent": False, "answered": False, "adequate": False,
              "feedback": "", "probe": "Think about what you could do with the cash today."}
    result, _ = _answer(monkeypatch, parsed, "I have no idea", prior_nonanswers=0)
    assert result["answered"] is False
    assert result.get("offer_move_on") is False
    assert result["probe"]  # a redirect was given
    assert not result.get("move_on")


def test_repeated_nonanswer_offers_move_on_redirect(monkeypatch):
    """After a prior non-answer, a second one stops probing and OFFERS to move on
    (the redirect that breaks the 'keep asking the same thing' loop)."""
    parsed = {"move_on_intent": False, "answered": False, "adequate": False,
              "feedback": "", "probe": "some deeper probe"}
    result, _ = _answer(monkeypatch, parsed, "still don't know", prior_nonanswers=1)
    assert result.get("offer_move_on") is True
    assert result["probe"] == OFFER_MOVE_ON_LINE


# ── 2. Silence (near-empty / placeholder utterance) ──────────────────────────
def test_silence_like_answer_does_not_crash(monkeypatch):
    """A near-silent utterance ('...') is handled as a non-answer with a redirect,
    not an exception."""
    parsed = {"move_on_intent": False, "answered": False, "adequate": False,
              "feedback": "", "probe": "Take your time — what comes to mind first?"}
    result, _ = _answer(monkeypatch, parsed, "...", prior_nonanswers=0)
    assert isinstance(result, dict)
    assert result["answered"] is False
    assert result["probe"]


# ── 3. Another language ──────────────────────────────────────────────────────
def test_other_language_real_answer_is_scored_not_stalled(monkeypatch):
    """A genuine answer in another language is evaluated normally (the model grades
    it), not treated as a non-answer or a move-on."""
    parsed = {"move_on_intent": False, "answered": True, "adequate": True,
              "feedback": "bien", "probe": ""}
    result, cur = _answer(monkeypatch, parsed,
                          "El valor del dinero en el tiempo: hoy puedo invertirlo.")
    assert result["answered"] is True
    assert not result.get("move_on")
    assert any("INSERT INTO evaluation" in s for s in cur.executed)


def test_other_language_move_on_advances(monkeypatch):
    """An explicit move-on in another language (model flags it) advances, no loop."""
    parsed = {"move_on_intent": True, "answered": False, "adequate": False,
              "feedback": "", "probe": ""}
    result, _ = _answer(monkeypatch, parsed, "pasemos a la siguiente pregunta")
    assert result["move_on"] is True
    assert result["probe"] == MOVE_ON_ACK_LINE


# ── 4. The full sequence, end to end, never stalls or crashes ────────────────
def test_nonanswer_then_silence_then_other_language_sequence(monkeypatch):
    """The literal S-C-2.4 scenario: three awkward turns in a row, each handled."""
    # turn 1: non-answer → scaffolding probe
    r1, _ = _answer(monkeypatch,
                    {"answered": False, "adequate": False, "feedback": "", "probe": "hint"},
                    "I don't know", prior_nonanswers=0)
    assert r1["answered"] is False and r1["probe"]
    # turn 2: silence → offered move-on (prior non-answer now on record)
    r2, _ = _answer(monkeypatch,
                    {"answered": False, "adequate": False, "feedback": "", "probe": "x"},
                    "um...", prior_nonanswers=1)
    assert r2.get("offer_move_on") is True and r2["probe"] == OFFER_MOVE_ON_LINE
    # turn 3: student switches language and asks to advance → advances
    r3, _ = _answer(monkeypatch,
                    {"move_on_intent": True, "answered": False, "adequate": False,
                     "feedback": "", "probe": ""},
                    "siguiente pregunta por favor")
    assert r3["move_on"] is True
    # none of the three raised — the sequence completed without stalling.
