"""Device-first exam recording — the "never loses an exam" core (Epistemy+ pilot).

An exam is recorded on the device as an ordered sequence of short audio chunks. Each
chunk is persisted locally (IndexedDB) the moment it is produced, then uploaded
independently via a presigned PUT. If the connection drops or the tab crashes, the
device re-reads its local chunks, asks the server which chunk indices it already has,
and re-uploads only the gaps — so a dropped connection costs nothing.

This module is the PURE reconciliation core (web-free, unit-tested): given the set of
chunk indices the server has received and the final index the device reports once
recording stops, it decides what is still missing and whether the recording is whole.
The IO shell (presign per chunk, record received indices, finalize) is wired on top.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable, Optional


class RecordingError(Exception):
    """A manifest invariant was violated (e.g. a chunk past the declared end)."""


@dataclass
class RecordingManifest:
    """Server-side view of one exam recording.

    ``received`` are the chunk indices successfully uploaded. ``final_index`` is the
    index of the LAST chunk, known only once the device signals it stopped recording
    (None while still live). A recording is complete when the end is known and every
    chunk from 0..final_index inclusive has arrived — the invariant the no-lost-audio
    gate is measured against.
    """
    exam_id: str
    received: set = field(default_factory=set)
    final_index: Optional[int] = None

    def ack(self, index: int) -> None:
        """Record that chunk ``index`` was uploaded. Idempotent (re-uploads are safe)."""
        if index < 0:
            raise RecordingError(f"chunk index must be >= 0, got {index}")
        if self.final_index is not None and index > self.final_index:
            raise RecordingError(f"chunk {index} is past the declared end {self.final_index}")
        self.received.add(index)

    def declare_end(self, final_index: int) -> None:
        """Device signals it stopped: ``final_index`` is the last chunk's index. A chunk
        already received beyond it is a contradiction (dropped/duplicated stream)."""
        if final_index < 0:
            raise RecordingError(f"final index must be >= 0, got {final_index}")
        beyond = [i for i in self.received if i > final_index]
        if beyond:
            raise RecordingError(f"received chunks {sorted(beyond)} beyond declared end {final_index}")
        self.final_index = final_index

    def missing(self) -> list:
        """Chunk indices still needed. While live (no end yet) only the gaps BELOW the
        highest received index are returned — more chunks may still be coming above it.
        Once the end is declared, gaps up to and including final_index are returned."""
        if self.final_index is not None:
            upper = self.final_index
        elif self.received:
            upper = max(self.received)
        else:
            return []
        return [i for i in range(upper + 1) if i not in self.received]

    def is_complete(self) -> bool:
        """True only when the end is known and no chunk is missing."""
        return self.final_index is not None and not self.missing()


def plan_resume(received: Iterable[int], device_chunks: Iterable[int]) -> list:
    """On reconnect, the device holds ``device_chunks`` locally and the server has
    ``received``. Return the chunks the device must (re-)upload: everything it holds
    that the server lacks, in order. Pure — the heart of crash recovery."""
    have = set(received)
    return sorted(i for i in set(device_chunks) if i not in have)
