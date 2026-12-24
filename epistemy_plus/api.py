"""Epistemy+ HTTP router — the chunked-upload shell's endpoints.

Mounted on the existing platform FastAPI app (reusing its auth middleware, storage,
DB pool and settings) rather than a second Cloud Run service — fewer moving parts on
the pilot's critical path; it can be split out later. Professor-gated and org-scoped
(RLS via repo.set_tenant). The real work lives in ChunkUploadService + PgManifestStore;
these handlers are the thin IO shell, wired with the app's own helpers so no private
http_app internals are duplicated.

Routes (all under /api/plus/, authenticated professor):
  POST /api/plus/exams/{exam_id}/chunks/{index}/upload-url  -> presigned PUT for a chunk
  POST /api/plus/exams/{exam_id}/chunks/{index}/ack         -> confirm a chunk landed
  POST /api/plus/exams/{exam_id}/finalize                   -> device declares the last index
  GET  /api/plus/exams/{exam_id}/resume                     -> resume state after a reconnect
"""
from __future__ import annotations

from fastapi import Header
from pydantic import BaseModel, Field

from backend.models import Role
from backend.api.service import AuthorizationError
from epistemy_plus.upload import ChunkUploadService, PgManifestStore
from backend.observability import SpanKind, journey_span


class FinalizeRequest(BaseModel):
    """Device signals it stopped recording: the last chunk's index."""
    final_index: int = Field(..., ge=0)


def register_epistemy_plus(app, deps, request_repo, release_repo, factory, guard) -> None:
    """Attach the Epistemy+ routes. The app's own `_request_repo`/`_release_repo`,
    `factory` and `_guard` are passed in so this module reuses the platform plumbing
    without importing http_app internals."""

    def _svc(d, repo, x_user_id, x_role, x_org_name) -> ChunkUploadService:
        api = factory.build_api(d["settings"], repo, d["storage"], d["queue"])
        caller = api.caller_for_org(x_user_id, x_role, x_org_name)
        if caller.role != Role.PROFESSOR:
            raise AuthorizationError("professor role required")
        repo.set_tenant(caller.org_id)          # RLS: scope exam_recording to this org
        return ChunkUploadService(d["storage"], PgManifestStore(repo.conn), caller.org_id)

    @app.post("/api/plus/exams/{exam_id}/chunks/{index}/upload-url")
    def chunk_upload_url(exam_id: str, index: int, x_org_name: str = Header(...),
                         x_user_id: str = Header("operator"), x_role: str = Header("professor")):
        def _do():
            d = deps(); repo = request_repo(d)
            try:
                with journey_span("recording.chunk.upload", kind=SpanKind.PRODUCER,
                                  attributes={"epistemy.exam.id": exam_id, "epistemy.chunk.index": index}):
                    return _svc(d, repo, x_user_id, x_role, x_org_name).presign_chunk(exam_id, index)
            finally:
                release_repo(d, repo)
        return guard(deps, _do)

    @app.post("/api/plus/exams/{exam_id}/chunks/{index}/ack")
    def chunk_ack(exam_id: str, index: int, x_org_name: str = Header(...),
                  x_user_id: str = Header("operator"), x_role: str = Header("professor")):
        def _do():
            d = deps(); repo = request_repo(d)
            try:
                with journey_span("recording.chunk.ack",
                                  attributes={"epistemy.exam.id": exam_id, "epistemy.chunk.index": index}):
                    return _svc(d, repo, x_user_id, x_role, x_org_name).ack_chunk(exam_id, index)
            finally:
                release_repo(d, repo)
        return guard(deps, _do)

    @app.post("/api/plus/exams/{exam_id}/finalize")
    def finalize(exam_id: str, req: FinalizeRequest, x_org_name: str = Header(...),
                 x_user_id: str = Header("operator"), x_role: str = Header("professor")):
        def _do():
            d = deps(); repo = request_repo(d)
            try:
                with journey_span("recording.finalize",
                                  attributes={"epistemy.exam.id": exam_id}):
                    return _svc(d, repo, x_user_id, x_role, x_org_name).declare_end(
                        exam_id, req.final_index)
            finally:
                release_repo(d, repo)
        return guard(deps, _do)

    @app.get("/api/plus/exams/{exam_id}/resume")
    def resume(exam_id: str, x_org_name: str = Header(...),
               x_user_id: str = Header("operator"), x_role: str = Header("professor")):
        def _do():
            d = deps(); repo = request_repo(d)
            try:
                with journey_span("recording.resume",
                                  attributes={"epistemy.exam.id": exam_id}):
                    return _svc(d, repo, x_user_id, x_role, x_org_name).resume_state(exam_id)
            finally:
                release_repo(d, repo)
        return guard(deps, _do)
