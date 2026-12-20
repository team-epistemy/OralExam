"""Question provenance for PROFESSOR views: which uploaded file (and which
slide / page of it) a question came from.

Two provenance sources, most precise first:

  1. ``question.source_chunks`` — chunk ids the question was written from. Each
     chunk carries ``position`` (``slide_no`` for PPTX, ``page_no`` for PDF), so
     this yields file name + locator ("Slide 12", "Pages 4–5").
  2. ``question.concept_ids`` — the concept the question probes. ``course_concept``
     records which material versions each concept was extracted from, so this
     yields the file name only (``locator`` is None — a page is never guessed).

All lookups are batched: at most two queries per request regardless of how many
questions are resolved. Callers MUST only attach the result to staff-facing
payloads — students never see where a question came from.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any, Dict, Hashable, Iterable, List, Optional

from backend.app.concept_graph import slug

_EN_DASH = "\u2013"


def _as_dict(v: Any) -> dict:
    if isinstance(v, dict):
        return v
    if isinstance(v, str) and v.strip().startswith("{"):
        try:
            d = json.loads(v)
            return d if isinstance(d, dict) else {}
        except ValueError:
            return {}
    return {}


def _as_list(v: Any) -> list:
    if isinstance(v, list):
        return v
    if isinstance(v, str) and v.strip().startswith("["):
        try:
            d = json.loads(v)
            return d if isinstance(d, list) else []
        except ValueError:
            return []
    return []


def _is_uuid(v: Any) -> bool:
    try:
        uuid.UUID(str(v))
        return True
    except (ValueError, TypeError, AttributeError):
        return False


def _compress(nums: Iterable[int]) -> str:
    """[3, 4, 5, 9] -> '3–5, 9' (sorted, deduped, contiguous runs collapsed)."""
    ns = sorted(set(nums))
    runs: List[str] = []
    i = 0
    while i < len(ns):
        j = i
        while j + 1 < len(ns) and ns[j + 1] == ns[j] + 1:
            j += 1
        runs.append(str(ns[i]) if i == j else f"{ns[i]}{_EN_DASH}{ns[j]}")
        i = j + 1
    return ", ".join(runs)


def _ints(positions: Iterable[Any], key: str) -> List[int]:
    out = []
    for p in positions:
        v = _as_dict(p).get(key)
        if isinstance(v, int) and not isinstance(v, bool) and v > 0:
            out.append(v)
    return out


def format_locator(positions: Iterable[Any]) -> Optional[str]:
    """Human locator for a file's cited chunk positions.

    Slides win over pages (a PPTX chunk never carries a page). Returns None when
    no chunk has a slide/page number (DOCX, Markdown, CSV...) — never invents one.
    """
    positions = list(positions or [])
    for key, singular, plural in (("slide_no", "Slide", "Slides"), ("page_no", "Page", "Pages")):
        nums = _ints(positions, key)
        if nums:
            label = plural if len(set(nums)) > 1 else singular
            return f"{label} {_compress(nums)}"
    return None


def chunk_ids_of(source_chunks: Any) -> List[str]:
    """Valid chunk-id strings from a stored ``source_chunks`` value (list of ids,
    or of ``{"chunk_id": ...}`` dicts; JSON text tolerated). Order preserved."""
    out: List[str] = []
    for item in _as_list(source_chunks):
        cid = item.get("chunk_id") if isinstance(item, dict) else item
        if cid and _is_uuid(cid) and str(cid) not in out:
            out.append(str(cid))
    return out


def resolve_sources(cur, course_id: Optional[str],
                    questions: Dict[Hashable, dict]) -> Dict[Hashable, List[dict]]:
    """Map each question key to its ordered, deduped source list.

    ``questions``: ``{key: {"source_chunks": [...], "concept_ids": [...]}}``.
    Each source: ``{file_name, material_version_id, source_type, locator}``.
    A question with no resolvable provenance maps to ``[]``.
    """
    result: Dict[Hashable, List[dict]] = {k: [] for k in questions}
    if not questions:
        return result

    # ── 1. chunk-level provenance (file + slide/page) ────────────────────────
    wanted_chunks: List[str] = []
    per_q_chunks: Dict[Hashable, List[str]] = {}
    for k, q in questions.items():
        ids = chunk_ids_of(q.get("source_chunks"))
        per_q_chunks[k] = ids
        wanted_chunks.extend(i for i in ids if i not in wanted_chunks)

    chunk_rows: Dict[str, dict] = {}
    if wanted_chunks:
        cur.execute(
            """SELECT c.chunk_id::text, c.material_version_id::text, c.position,
                      mv.file_name, mv.source_type
               FROM chunk c
               JOIN material_version mv ON mv.material_version_id = c.material_version_id
               WHERE c.chunk_id = ANY(%s::uuid[])""",
            (wanted_chunks,))
        for r in cur.fetchall():
            chunk_rows[str(r[0])] = {"mv": str(r[1]), "position": _as_dict(r[2]),
                                     "file_name": r[3], "source_type": r[4]}

    need_concepts = []
    for k, ids in per_q_chunks.items():
        by_mv: Dict[str, dict] = {}
        for cid in ids:
            row = chunk_rows.get(cid)
            if not row:
                continue    # chunk deleted (material re-ingested/removed)
            e = by_mv.setdefault(row["mv"], {"file_name": row["file_name"],
                                             "source_type": row["source_type"],
                                             "positions": []})
            e["positions"].append(row["position"])
        result[k] = [{"file_name": e["file_name"], "material_version_id": mv,
                      "source_type": e["source_type"],
                      "locator": format_locator(e["positions"])}
                     for mv, e in by_mv.items()]
        if not result[k]:
            need_concepts.append(k)

    # ── 2. concept-level fallback (file name only) ───────────────────────────
    concept_keys = {k: [str(c) for c in _as_list(questions[k].get("concept_ids")) if c]
                    for k in need_concepts}
    if not course_id or not any(concept_keys.values()):
        return result
    cur.execute("SELECT to_regclass('public.course_concept')")
    reg = cur.fetchone()
    if not reg or reg[0] is None:
        return result
    cur.execute(
        """SELECT cc.label, mv.material_version_id::text, mv.file_name, mv.source_type
           FROM course_concept cc
           CROSS JOIN LATERAL jsonb_array_elements_text(cc.source_material_version_ids) AS s(mv_id)
           JOIN material_version mv ON mv.material_version_id::text = s.mv_id
           WHERE cc.course_id = %s::uuid
           ORDER BY mv.file_name""",
        (str(course_id),))
    by_concept: Dict[str, List[dict]] = {}
    for label, mv, file_name, source_type in cur.fetchall():
        src = {"file_name": file_name, "material_version_id": str(mv),
               "source_type": source_type, "locator": None}
        for key in {slug(label or ""), (label or "").strip().lower()}:
            by_concept.setdefault(key, []).append(src)

    for k, cids in concept_keys.items():
        seen, out = set(), []
        for c in cids:
            for key in (c.strip().lower(), slug(c)):
                for src in by_concept.get(key, []):
                    if src["material_version_id"] not in seen:
                        seen.add(src["material_version_id"])
                        out.append(dict(src))
        result[k] = out
    return result


def attach_sources(cur, course_id: Optional[str], items: List[dict], *,
                   chunks_key: str = "source_chunks",
                   concepts_key: str = "concept_ids") -> List[dict]:
    """Convenience: set ``item["sources"]`` on each dict in place (by index).
    A missing ``concepts_key`` list falls back to a scalar ``concept_id``."""
    qs = {}
    for i, it in enumerate(items):
        concepts = it.get(concepts_key)
        if concepts is None and it.get("concept_id"):
            concepts = [it["concept_id"]]
        qs[i] = {"source_chunks": it.get(chunks_key), "concept_ids": concepts or []}
    resolved = resolve_sources(cur, course_id, qs)
    for i, it in enumerate(items):
        it["sources"] = resolved.get(i, [])
    return items


# Exposed for the prompt-citation path in _build_question_dicts.
SOURCE_TAG_RE = re.compile(r"^\s*\[?S?(\d+)\]?\s*$", re.IGNORECASE)


def map_cited_sources(cited: Any, chunk_ids: List[Optional[str]]) -> List[str]:
    """LLM cites prompt excerpts as "S1", "S3" (1-based). Map to chunk ids,
    dropping out-of-range / malformed tags. Order preserved, deduped."""
    out: List[str] = []
    for tag in _as_list(cited) if not isinstance(cited, (str, int)) else [cited]:
        m = SOURCE_TAG_RE.match(str(tag))
        if not m:
            continue
        idx = int(m.group(1)) - 1
        if 0 <= idx < len(chunk_ids) and chunk_ids[idx] and chunk_ids[idx] not in out:
            out.append(chunk_ids[idx])
    return out
