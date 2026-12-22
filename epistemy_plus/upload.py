"""Chunked-upload IO shell (Epistemy+ pilot) — the device-first recording's server side.

The device records an exam as ordered chunks and uploads each via a presigned PUT to a
deterministic key, so a re-upload overwrites rather than orphans. The server keeps a
durable manifest of which chunk indices have arrived and the declared end, so after a
crash the device asks for the resume state and re-sends only the gaps (see
recording.plan_resume). The manifest MUST be durable — that is the no-lost-audio
guarantee — so the store is a pluggable protocol: Postgres in production, in-memory in
tests. Storage is the platform's presign surface (storage/s3_client), reused as-is.
"""
from __future__ import annotations

from typing import Optional, Protocol

from epistemy_plus.recording import RecordingManifest

MAX_CHUNK_BYTES = 25 * 1024 * 1024          # a few minutes of Opus/WebM, generous
CHUNK_MIME = "audio/webm"


class ManifestStore(Protocol):
    """Durable persistence for a recording manifest, keyed by exam id within an org."""

    def load(self, org_id: str, exam_id: str) -> Optional[RecordingManifest]: ...

    def save(self, org_id: str, manifest: RecordingManifest) -> None: ...


class InMemoryManifestStore:
    """Process-local store for tests/dev. NOT durable across instances — never ship it
    to Cloud Run (use PgManifestStore), or a crash would lose the resume state."""

    def __init__(self):
        self._by_key: dict = {}

    def load(self, org_id: str, exam_id: str) -> Optional[RecordingManifest]:
        return self._by_key.get((org_id, exam_id))

    def save(self, org_id: str, manifest: RecordingManifest) -> None:
        self._by_key[(org_id, manifest.exam_id)] = manifest


class ChunkUploadService:
    """Mint per-chunk presigned PUTs and keep the durable manifest in step. One instance
    per org (tenant-scoped), reused across requests."""

    def __init__(self, storage, store: ManifestStore, org_id: str,
                 max_bytes: int = MAX_CHUNK_BYTES, mime: str = CHUNK_MIME):
        self._storage = storage
        self._store = store
        self._org_id = org_id
        self._max_bytes = max_bytes
        self._mime = mime

    def _key(self, exam_id: str, index: int) -> str:
        # Deterministic per (org, exam, chunk) so a retry overwrites, never orphans.
        return f"exam-audio/{self._org_id}/{exam_id}/chunk-{int(index)}.webm"

    def _manifest(self, exam_id: str) -> RecordingManifest:
        m = self._store.load(self._org_id, exam_id)
        return m if m is not None else RecordingManifest(exam_id=exam_id)

    def presign_chunk(self, exam_id: str, index: int) -> dict:
        """Presigned PUT for one chunk. Does not touch the manifest — the chunk only
        counts once the device confirms the upload via ack_chunk."""
        key = self._key(exam_id, index)
        url = self._storage.presign_put(key, self._mime, self._max_bytes)
        return {"index": int(index), "key": key, "upload_url": url}

    def ack_chunk(self, exam_id: str, index: int) -> dict:
        """Record that a chunk landed; return the fresh resume state."""
        m = self._manifest(exam_id)
        m.ack(int(index))
        self._store.save(self._org_id, m)
        return self._state(m)

    def declare_end(self, exam_id: str, final_index: int) -> dict:
        """Device stopped recording: pin the last chunk index. Idempotent."""
        m = self._manifest(exam_id)
        m.declare_end(int(final_index))
        self._store.save(self._org_id, m)
        return self._state(m)

    def resume_state(self, exam_id: str) -> dict:
        """What the device needs on reconnect to reconcile its local chunks."""
        return self._state(self._manifest(exam_id))

    @staticmethod
    def _state(m: RecordingManifest) -> dict:
        return {"exam_id": m.exam_id, "received": sorted(m.received),
                "final_index": m.final_index, "missing": m.missing(),
                "complete": m.is_complete()}


class PgManifestStore:
    """Durable manifest in Postgres (migration_epx_001). Received indices are stored as
    an int[] and the declared end as a nullable int, one row per (org, exam). The caller
    passes a tenant-bound connection (RLS org scope already set)."""

    def __init__(self, conn):
        self._conn = conn

    def load(self, org_id: str, exam_id: str) -> Optional[RecordingManifest]:
        with self._conn.cursor() as cur:
            cur.execute("SELECT to_regclass('public.exam_recording')")
            if cur.fetchone()[0] is None:
                return None
            cur.execute(
                "SELECT received, final_index FROM exam_recording "
                "WHERE org_id = %s::uuid AND exam_id = %s",
                (org_id, exam_id))
            row = cur.fetchone()
        if not row:
            return None
        received, final_index = row
        return RecordingManifest(exam_id=exam_id,
                                 received=set(received or []), final_index=final_index)

    def save(self, org_id: str, manifest: RecordingManifest) -> None:
        with self._conn.cursor() as cur:
            cur.execute(
                """INSERT INTO exam_recording (org_id, exam_id, received, final_index)
                     VALUES (%s::uuid, %s, %s, %s)
                   ON CONFLICT (org_id, exam_id) DO UPDATE
                     SET received = EXCLUDED.received,
                         final_index = EXCLUDED.final_index,
                         updated_at = NOW()""",
                (org_id, manifest.exam_id, sorted(manifest.received), manifest.final_index))
        self._conn.commit()
