"""Unit tests for the Epistemy+ chunked-upload service."""
import pytest

from epistemy_plus.upload import ChunkUploadService, InMemoryManifestStore


class _FakeStorage:
    """Records presign_put calls and returns a deterministic fake URL."""
    def __init__(self):
        self.calls = []

    def presign_put(self, key, mime_type, max_bytes):
        self.calls.append((key, mime_type, max_bytes))
        return f"https://upload.test/{key}?sig=x"


def _svc(org="org-1"):
    return ChunkUploadService(_FakeStorage(), InMemoryManifestStore(), org_id=org)


def test_presign_uses_a_deterministic_per_chunk_key_and_does_not_ack():
    svc = _svc()
    out = svc.presign_chunk("exam-1", 0)
    assert out["key"] == "exam-audio/org-1/exam-1/chunk-0.webm"
    assert out["upload_url"].startswith("https://upload.test/")
    assert out["index"] == 0
    # presign alone must not mark the chunk received — only a confirmed upload counts.
    assert svc.resume_state("exam-1")["received"] == []


def test_retry_presign_same_chunk_overwrites_same_key():
    svc = _svc()
    a = svc.presign_chunk("exam-1", 2)["key"]
    b = svc.presign_chunk("exam-1", 2)["key"]
    assert a == b          # deterministic → retry overwrites, never orphans


def test_ack_then_resume_tracks_received_and_gaps_while_live():
    svc = _svc()
    for i in (0, 1, 3):
        svc.ack_chunk("exam-1", i)
    st = svc.resume_state("exam-1")
    assert st["received"] == [0, 1, 3]
    assert st["missing"] == [2]          # gap below the high-water mark
    assert st["final_index"] is None
    assert st["complete"] is False


def test_declare_end_and_fill_gap_completes():
    svc = _svc()
    for i in (0, 1, 3):
        svc.ack_chunk("exam-1", i)
    svc.declare_end("exam-1", 3)
    assert svc.resume_state("exam-1")["complete"] is False
    st = svc.ack_chunk("exam-1", 2)      # crash-recovery re-upload of the gap
    assert st["missing"] == [] and st["complete"] is True


def test_manifest_is_isolated_per_exam_and_org():
    store = InMemoryManifestStore()
    storage = _FakeStorage()
    a = ChunkUploadService(storage, store, org_id="org-1")
    b = ChunkUploadService(storage, store, org_id="org-2")
    a.ack_chunk("exam-1", 0)
    assert b.resume_state("exam-1")["received"] == []   # different org, same exam id
    a.ack_chunk("exam-9", 0)
    assert a.resume_state("exam-1")["received"] == [0]  # different exam, same org
