"""Unit tests for the Epistemy+ device-first recording core (never-loses-an-exam)."""
import pytest

from epistemy_plus.recording import RecordingManifest, RecordingError, plan_resume


def _m(**kw):
    return RecordingManifest(exam_id="e1", **kw)


# ── live recording (end not yet declared) ────────────────────────────────────
def test_live_missing_reports_only_gaps_below_the_high_water_mark():
    m = _m()
    for i in (0, 1, 3):
        m.ack(i)
    # chunk 2 is a gap; nothing above 3 is "missing" yet — more may still come.
    assert m.missing() == [2]
    assert m.is_complete() is False


def test_live_contiguous_has_no_gaps_but_is_not_complete():
    m = _m()
    for i in (0, 1, 2):
        m.ack(i)
    assert m.missing() == []
    assert m.is_complete() is False      # end unknown → not done


def test_empty_manifest_is_not_complete():
    m = _m()
    assert m.missing() == [] and m.is_complete() is False


# ── finalized recording ──────────────────────────────────────────────────────
def test_complete_when_end_declared_and_all_present():
    m = _m()
    for i in range(4):
        m.ack(i)
    m.declare_end(3)
    assert m.missing() == []
    assert m.is_complete() is True


def test_end_declared_with_a_gap_is_incomplete_until_the_gap_fills():
    m = _m()
    for i in (0, 1, 3):
        m.ack(i)
    m.declare_end(3)
    assert m.missing() == [2]
    assert m.is_complete() is False
    m.ack(2)                              # crash-recovery re-upload lands
    assert m.is_complete() is True


def test_ack_is_idempotent():
    m = _m()
    m.ack(0); m.ack(0); m.ack(1)
    assert m.received == {0, 1}


# ── invariant violations ─────────────────────────────────────────────────────
def test_negative_index_rejected():
    with pytest.raises(RecordingError):
        _m().ack(-1)


def test_chunk_beyond_declared_end_rejected():
    m = _m(); m.declare_end(2)
    with pytest.raises(RecordingError):
        m.ack(3)


def test_declaring_end_below_a_received_chunk_rejected():
    m = _m(); m.ack(5)
    with pytest.raises(RecordingError):
        m.declare_end(3)               # contradicts an already-received chunk 5


# ── crash recovery reconciliation ────────────────────────────────────────────
def test_plan_resume_returns_only_device_chunks_the_server_lacks_in_order():
    # server has 0,1,4; device holds 0..5 → re-upload 2,3,5.
    assert plan_resume(received=[0, 1, 4], device_chunks=[0, 1, 2, 3, 4, 5]) == [2, 3, 5]


def test_plan_resume_nothing_to_do_when_server_has_everything():
    assert plan_resume(received=[0, 1, 2], device_chunks=[0, 1, 2]) == []
