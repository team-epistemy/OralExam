"""Expected-path generation must never run inside a request.

Covers the pieces that keep the ~10s Claude call off the answer path: the
in-flight guard (so concurrent sub-turns don't fire duplicate calls), the
per-question commit, and the "one question failing isn't the batch" contract.
"""
import pytest

pytest.importorskip("fastapi")

from backend.app import http_app  # noqa: E402


class FakeCursor:
    """Records executed SQL; context-manager shaped like psycopg's cursor."""

    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.log.append((" ".join(sql.split()), params))


class FakeConn:
    def __init__(self):
        self.log = []
        self.commits = 0
        self.rollbacks = 0
        self.closed = False

    def cursor(self):
        return FakeCursor(self.log)

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def _clear_inflight():
    http_app._INFLIGHT_PATHS.clear()
    yield
    http_app._INFLIGHT_PATHS.clear()


def test_store_expected_path_commits_the_update(monkeypatch):
    monkeypatch.setattr(http_app, "_generate_expected_path",
                        lambda *a, **k: {"nodes": [{"label": "n"}], "edges": []})
    conn = FakeConn()
    http_app._store_expected_path(conn, object(), "q" * 36, "text", ["c"])
    assert conn.commits == 1
    sql, params = conn.log[0]
    assert sql.startswith("UPDATE question SET expected_path")
    assert params[1] == "q" * 36


def test_store_expected_path_skips_the_write_when_generation_is_empty(monkeypatch):
    """An empty path must not be persisted — the no-path rubric handles it."""
    monkeypatch.setattr(http_app, "_generate_expected_path",
                        lambda *a, **k: {"nodes": [], "edges": []})
    conn = FakeConn()
    http_app._store_expected_path(conn, object(), "q" * 36, "text", ["c"])
    assert conn.log == []
    assert conn.commits == 0


def test_fill_bg_continues_after_one_question_fails(monkeypatch):
    calls = []

    def flaky(settings, text, concepts, modality="conceptual"):
        calls.append(text)
        if text == "boom":
            raise RuntimeError("model said no")
        return {"nodes": [{"label": "n"}], "edges": []}

    conn = FakeConn()
    monkeypatch.setattr(http_app, "_generate_expected_path", flaky)
    monkeypatch.setattr(http_app.factory, "db_connection", lambda s: conn)

    http_app._fill_expected_paths_bg(object(), "org-1", [
        ("a" * 36, "first", ["c"]),
        ("b" * 36, "boom", ["c"]),
        ("c" * 36, "third", ["c"]),
    ])

    assert calls == ["first", "boom", "third"]
    assert conn.rollbacks == 1
    assert conn.closed is True
    # set_config + the two successful UPDATEs
    assert sum(1 for sql, _ in conn.log if sql.startswith("UPDATE question")) == 2


def test_fill_bg_passes_modality_through(monkeypatch):
    """P-Q: a 4-tuple item carries modality into path generation; a 3-tuple defaults
    to conceptual (backward compatible)."""
    seen = []

    def gen(settings, text, concepts, modality="conceptual"):
        seen.append((text, modality))
        return {"nodes": [{"label": "n"}], "edges": []}

    conn = FakeConn()
    monkeypatch.setattr(http_app, "_generate_expected_path", gen)
    monkeypatch.setattr(http_app.factory, "db_connection", lambda s: conn)
    http_app._fill_expected_paths_bg(object(), "org-1", [
        ("a" * 36, "conceptual-q", ["c"]),                # 3-tuple → conceptual
        ("b" * 36, "quant-q", ["c"], "quantitative"),     # 4-tuple → quantitative
    ])
    assert ("conceptual-q", "conceptual") in seen
    assert ("quant-q", "quantitative") in seen


def test_fill_bg_always_releases_the_inflight_ids(monkeypatch):
    """Even when the connection itself fails, ids must not stay wedged in-flight."""
    def boom(_settings):
        raise RuntimeError("no db")

    monkeypatch.setattr(http_app.factory, "db_connection", boom)
    http_app._INFLIGHT_PATHS.add("a" * 36)
    http_app._fill_expected_paths_bg(object(), "org-1", [("a" * 36, "t", ["c"])])
    assert "a" * 36 not in http_app._INFLIGHT_PATHS


def test_async_dedups_in_flight_questions(monkeypatch):
    started = []
    monkeypatch.setattr(http_app.threading, "Thread",
                        lambda **kw: type("T", (), {"start": lambda s: started.append(kw["args"][2])})())

    http_app._fill_expected_paths_async(object(), "org-1", [("q" * 36, "t", ["c"])])
    # Second call for the same question while the first is in flight: no new thread.
    http_app._fill_expected_paths_async(object(), "org-1", [("q" * 36, "t", ["c"])])

    assert len(started) == 1
    assert started[0] == [("q" * 36, "t", ["c"])]


def test_async_starts_nothing_when_every_id_is_in_flight(monkeypatch):
    monkeypatch.setattr(http_app.threading, "Thread",
                        lambda **kw: pytest.fail("should not spawn a thread"))
    http_app._INFLIGHT_PATHS.add("q" * 36)
    http_app._fill_expected_paths_async(object(), "org-1", [("q" * 36, "t", ["c"])])


def test_generator_is_bounded(monkeypatch):
    """The generator must cap retries and wall clock, or a bad sample stacks calls."""
    seen = {}

    def fake_call(settings, system, user, **kw):
        seen.update(kw)
        return {"nodes": []}

    monkeypatch.setattr(http_app, "call_bedrock", fake_call)
    http_app._generate_expected_path(object(), "q text", ["c"])
    assert seen["retries"] == 1
    assert seen["timeout"] == http_app.EXPECTED_PATH_TIMEOUT_S


def test_await_returns_immediately_when_nothing_is_in_flight(monkeypatch):
    """No queued fill means no point waiting — degrade now, don't stall the turn."""
    monkeypatch.setattr(http_app.time, "sleep",
                        lambda s: pytest.fail("should not have slept"))
    repo = type("R", (), {"conn": FakeConn()})()
    assert http_app._await_expected_path(repo, "q" * 36, 6.0) == {}


def test_await_polls_until_the_path_lands(monkeypatch):
    """In-flight: poll, and return the path as soon as the worker commits it."""
    reads = []

    def fake_read(_repo, qid):
        reads.append(qid)
        return {"nodes": [{"label": "n"}]} if len(reads) >= 3 else {}

    monkeypatch.setattr(http_app, "_read_expected_path", fake_read)
    monkeypatch.setattr(http_app.time, "sleep", lambda s: None)
    http_app._INFLIGHT_PATHS.add("q" * 36)

    out = http_app._await_expected_path(object(), "q" * 36, 6.0)
    assert out["nodes"][0]["label"] == "n"
    assert len(reads) == 3


def test_await_gives_up_at_the_budget(monkeypatch):
    """Past the budget it must return empty so the turn degrades instead of hanging."""
    monkeypatch.setattr(http_app, "_read_expected_path", lambda *a: {})
    monkeypatch.setattr(http_app.time, "sleep", lambda s: None)
    clock = iter([0.0, 0.0, 99.0, 99.0])
    monkeypatch.setattr(http_app.time, "monotonic", lambda: next(clock))
    http_app._INFLIGHT_PATHS.add("q" * 36)
    assert http_app._await_expected_path(object(), "q" * 36, 6.0) == {}


def test_await_stops_as_soon_as_the_filler_gives_up(monkeypatch):
    """A dead filler must end the wait, not leave the turn sitting out the budget.

    An empty path reads the same whether the worker is about to commit or has
    already failed, so the in-flight set is the only signal. A bad API key fails
    in ~0.3s; without this check all five sub-turns of every question would each
    still burn the remaining ~5.7s waiting for a thread that is gone.
    """
    qid = "d" * 36

    def fake_read(_repo, _qid):
        reads.append(_qid)
        http_app._INFLIGHT_PATHS.discard(qid)   # worker dies right after poll 1
        return {}

    reads = []
    monkeypatch.setattr(http_app, "_read_expected_path", fake_read)
    monkeypatch.setattr(http_app.time, "sleep",
                        lambda s: pytest.fail("should not have slept"))
    http_app._INFLIGHT_PATHS.add(qid)
    try:
        assert http_app._await_expected_path(object(), qid, 6.0) == {}
    finally:
        http_app._INFLIGHT_PATHS.discard(qid)
    assert len(reads) == 1


def test_prefill_queues_only_questions_missing_a_path(monkeypatch):
    queued = []
    monkeypatch.setattr(http_app, "_fill_expected_paths_async",
                        lambda s, o, items: queued.extend(items))

    class Cur(FakeCursor):
        def fetchall(self):
            # (question_id, difficulty) — only the second question lacks a path;
            # its difficulty carries the quantitative modality.
            return [("b" * 36, {"level": "balanced", "modality": "quantitative"})]

    conn = FakeConn()
    conn.cursor = lambda: Cur(conn.log)
    repo = type("R", (), {"conn": conn})()
    qrows = [("a" * 36, "q one", ["c1"], 0), ("b" * 36, "q two", ["c2"], 1)]

    http_app._prefill_session_paths(repo, object(), "org-1", qrows)
    # The queued item carries the modality read from the question's difficulty.
    assert queued == [("b" * 36, "q two", ["c2"], "quantitative")]


def test_prefill_is_silent_on_an_unmigrated_db(monkeypatch):
    """No expected_path column must not break exam start."""
    monkeypatch.setattr(http_app, "_fill_expected_paths_async",
                        lambda *a: pytest.fail("should not queue"))

    class Boom(FakeCursor):
        def execute(self, sql, params=None):
            raise RuntimeError('column "expected_path" does not exist')

    conn = FakeConn()
    conn.cursor = lambda: Boom(conn.log)
    repo = type("R", (), {"conn": conn})()
    http_app._prefill_session_paths(repo, object(), "org-1", [("a" * 36, "t", [], 0)])
    assert conn.rollbacks == 1
