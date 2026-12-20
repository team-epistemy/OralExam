"""Provisioning endpoints: professors (admin-created), invitations (self-serve join).

All tenant writes bind app.org_id to the caller's verified org_id (the x-org-name
header, overwritten by the auth middleware). Redemption is the one exception: the
redeemer has no app_user yet, so it validates the raw token and calls the
SECURITY DEFINER auth.redeem_invitation to provision atomically.
"""
from __future__ import annotations
import hashlib
import json
import re
import secrets
from datetime import datetime
from typing import List

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

from backend.app import factory
from backend.auth.provision import (
    cognito_admin_create, cognito_provision_student, cognito_reset_password,
    insert_app_user)
from backend.models import Role

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class ProfessorRequest(BaseModel):
    email: str
    password: str | None = None


class StudentRequest(BaseModel):
    email: str
    course_id: str | None = None
    password: str | None = None


class StudentBatchRequest(BaseModel):
    emails: List[str]
    course_id: str | None = None


class ResetPasswordRequest(BaseModel):
    email: str


class InvitationRequest(BaseModel):
    course_id: str | None = None
    capacity: int = 1
    expires_at: datetime | None = None


class RedeemRequest(BaseModel):
    code: str


def _require(role: str, *allowed: str) -> None:
    if role not in allowed:
        raise HTTPException(status_code=403, detail="insufficient role")


def _require_course_staff(pool, role: str, org_id: str, email: str,
                          course_id: str | None) -> None:
    """A professor may only enroll into / mint codes for a course they're staff on
    (course_member). Platform admins keep org-wide reach. Runs BEFORE any Cognito
    side effect so a denied call provisions nothing."""
    if not course_id or role != Role.PROFESSOR.value:
        return
    import uuid
    from backend.app import course_access
    try:
        uuid.UUID(str(course_id))
    except ValueError:
        raise HTTPException(status_code=403, detail="course not found or not accessible")
    conn = pool.getconn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.org_id', %s, false)", (org_id,))
            ok = course_access.course_role(cur, course_id, email) in course_access.FULL_ACCESS_ROLES
        conn.rollback()
    finally:
        factory.return_connection_to_pool(pool, conn)
    if not ok:
        raise HTTPException(status_code=403, detail="course not found or not accessible")


def _require_resettable_student(pool, role: str, org_id: str, caller_email: str,
                                target_email: str) -> None:
    """Gate 'reset & reveal' BEFORE touching Cognito. The target must be a STUDENT
    account in the caller's org (never a professor/admin — that would be account
    takeover), and a professor may only reset students enrolled in a course they're
    staff on. Platform admins may reset any student in their org. 404 for every
    denial so the route can't be used to probe which emails exist."""
    deny = HTTPException(status_code=404, detail="no student account found for that email")
    conn = pool.getconn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.org_id', %s, false)", (org_id,))
            cur.execute("""SELECT 1 FROM auth.app_user
                            WHERE lower(email) = lower(%s) AND org_id = %s::uuid
                              AND role = 'student' LIMIT 1""", (target_email, org_id))
            if not cur.fetchone():
                raise deny
            if role == Role.PROFESSOR.value:
                cur.execute(
                    """SELECT 1
                         FROM course_member cm
                         JOIN auth.app_user staff ON staff.id = cm.app_user_id
                        WHERE lower(staff.email) = lower(%s)
                          AND cm.course_id IN (
                              SELECT ae.course_id FROM auth.enrollment ae
                                JOIN auth.app_user s ON s.id = ae.app_user_id
                               WHERE lower(s.email) = lower(%s))
                        LIMIT 1""", (caller_email, target_email))
                if not cur.fetchone():
                    raise deny
        conn.rollback()
    finally:
        factory.return_connection_to_pool(pool, conn)


def _hash_code(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def _temp_password() -> str:
    """A password satisfying the 12+ upper/lower/digit/symbol pool policy."""
    return "Ep1!" + secrets.token_urlsafe(9)


def _audit(cur, action: str, target: str, org_id: str, actor: str) -> None:
    """Append an audit row (INSERT-only table); tenant already bound."""
    cur.execute(
        "INSERT INTO auth.audit_log (action, target, org_id, meta) "
        "VALUES (%s, %s, %s, %s)",
        (action, target, org_id, json.dumps({"actor": actor})))


def _mirror_public_enrollment(cur, org_id: str, course_id: str, email: str) -> None:
    """Mirror an enrollment into public.enrollment (keyed by student email).

    The roster (list_students), the course student_count, and student assignment
    visibility all key off public.enrollment by email — auth.enrollment (by
    app_user_id) is invisible to them. Without this, a provisioned student never
    shows up as enrolled and may not see their assignments. Best-effort: the
    roster table is created lazily, so skip if it isn't present yet.
    """
    cur.execute("SELECT to_regclass('public.enrollment')")
    if cur.fetchone()[0] is None:
        return
    cur.execute(
        """INSERT INTO enrollment (org_id, course_id, student_email)
           VALUES (%s, %s, %s) ON CONFLICT (course_id, student_email) DO NOTHING""",
        (org_id, course_id, email.strip().lower()))


def register_auth_routes(app: FastAPI, deps) -> None:
    """Attach professor-provisioning and invitation endpoints."""

    @app.post("/api/auth/professors")
    def create_professor(req: ProfessorRequest, x_org_name: str = Header(...),
                         x_user_id: str = Header(...), x_role: str = Header(...)):
        """platform_admin creates a professor in their own org."""
        _require(x_role, Role.PLATFORM_ADMIN.value)
        d = deps()
        cognito = factory.build_cognito_config(d["settings"])
        sub = cognito_admin_create(cognito["user_pool_id"], req.email,
                                   cognito["region"], req.password)
        pool = d["pool"]
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.org_id', %s, false)", (x_org_name,))
                uid = insert_app_user(cur, sub, req.email, x_org_name, "professor")
                _audit(cur, "create_professor", req.email, x_org_name, x_user_id)
            conn.commit()
        finally:
            factory.return_connection_to_pool(pool, conn)
        return {"id": uid, "email": req.email, "role": "professor"}

    @app.post("/api/auth/students")
    def create_student(req: StudentRequest, x_org_name: str = Header(...),
                       x_user_id: str = Header(...), x_role: str = Header(...)):
        """professor/admin provisions a student (Cognito user + enrollment).

        Returns the temp password once so the professor can share it — the most
        reliable pilot path, no self-signup or email verification required.
        """
        _require(x_role, Role.PROFESSOR.value, Role.PLATFORM_ADMIN.value)
        password = req.password or _temp_password()
        d = deps()
        _require_course_staff(d["pool"], x_role, x_org_name, x_user_id, req.course_id)
        cognito = factory.build_cognito_config(d["settings"])
        # Never set a password on an account that already exists: that would let a
        # professor take over any user (incl. another professor/admin) by email.
        # Existing users are enrolled as-is; recovery goes through reset-password.
        sub, created = cognito_provision_student(cognito["user_pool_id"], req.email,
                                                 cognito["region"], password)
        pool = d["pool"]
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.org_id', %s, false)", (x_org_name,))
                uid = insert_app_user(cur, sub, req.email, x_org_name, "student")
                cur.execute("SELECT role FROM auth.app_user WHERE id = %s", (uid,))
                if cur.fetchone()[0] != "student":
                    conn.rollback()
                    raise HTTPException(status_code=409,
                                        detail="that email belongs to a staff account")
                if req.course_id:
                    cur.execute(
                        """INSERT INTO auth.enrollment (app_user_id, course_id, org_id)
                           VALUES (%s, %s, %s)
                           ON CONFLICT (app_user_id, course_id) DO NOTHING""",
                        (uid, req.course_id, x_org_name))
                    _mirror_public_enrollment(cur, x_org_name, req.course_id, req.email)
                _audit(cur, "create_student", req.email, x_org_name, x_user_id)
            conn.commit()
        finally:
            factory.return_connection_to_pool(pool, conn)
        return {"id": uid, "email": req.email, "role": "student",
                "password": password if created else None, "created": created}

    @app.post("/api/auth/students/reset-password")
    def reset_student_password(req: ResetPasswordRequest, x_org_name: str = Header(...),
                               x_user_id: str = Header(...), x_role: str = Header(...)):
        """professor/admin resets a student's password and returns the new temp once.

        A lost temp password can't be retrieved (Cognito stores only a hash), so
        recovery means minting a fresh one and revealing it here — the 'reset &
        reveal' path that keeps credentials always recoverable.
        """
        _require(x_role, Role.PROFESSOR.value, Role.PLATFORM_ADMIN.value)
        email = (req.email or "").strip().lower()
        if not _EMAIL_RE.match(email):
            raise HTTPException(status_code=400, detail="valid email required")
        password = _temp_password()
        d = deps()
        _require_resettable_student(d["pool"], x_role, x_org_name, x_user_id, email)
        cognito = factory.build_cognito_config(d["settings"])
        try:
            cognito_reset_password(cognito["user_pool_id"], email,
                                   cognito["region"], password)
        except Exception:
            raise HTTPException(status_code=404, detail="no account found for that email")
        pool = d["pool"]
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.org_id', %s, false)", (x_org_name,))
                _audit(cur, "reset_student_password", email, x_org_name, x_user_id)
            conn.commit()
        finally:
            factory.return_connection_to_pool(pool, conn)
        return {"email": email, "password": password}

    @app.post("/api/auth/students/batch")
    def create_students_batch(req: StudentBatchRequest, x_org_name: str = Header(...),
                              x_user_id: str = Header(...), x_role: str = Header(...)):
        """Provision many students in one call — resilient per row: existing users
        are enrolled without churning their password, and a single bad row is
        reported but never aborts the batch. Each NEW student's temp password is
        returned once. The client chunks large rosters so a request stays under the
        edge timeout; each row commits on its own so partial progress survives.
        """
        _require(x_role, Role.PROFESSOR.value, Role.PLATFORM_ADMIN.value)
        seen, emails = set(), []
        for raw in req.emails or []:
            e = (raw or "").strip().lower()
            if e and _EMAIL_RE.match(e) and e not in seen:
                seen.add(e)
                emails.append(e)

        d = deps()
        _require_course_staff(d["pool"], x_role, x_org_name, x_user_id, req.course_id)
        cognito = factory.build_cognito_config(d["settings"])
        pool = d["pool"]
        results = []
        for email in emails:
            password = _temp_password()
            try:
                sub, created = cognito_provision_student(
                    cognito["user_pool_id"], email, cognito["region"], password)
            except Exception as ex:  # Cognito-side failure (policy, throttle, …)
                results.append({"email": email, "status": "failed", "error": str(ex)[:200]})
                continue
            conn = pool.getconn()
            try:
                skipped_role = None
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.org_id', %s, false)", (x_org_name,))
                    uid = insert_app_user(cur, sub, email, x_org_name, "student")
                    cur.execute("SELECT role FROM auth.app_user WHERE id = %s", (uid,))
                    actual_role = cur.fetchone()[0]
                    if actual_role != "student":
                        # An existing professor/admin: role was preserved above —
                        # don't enroll them into the course as a student.
                        skipped_role = actual_role
                    else:
                        if req.course_id:
                            cur.execute(
                                """INSERT INTO auth.enrollment (app_user_id, course_id, org_id)
                                   VALUES (%s, %s, %s)
                                   ON CONFLICT (app_user_id, course_id) DO NOTHING""",
                                (uid, req.course_id, x_org_name))
                            _mirror_public_enrollment(cur, x_org_name, req.course_id, email)
                        _audit(cur, "create_student", email, x_org_name, x_user_id)
                if skipped_role:
                    # Don't persist the upsert for a staff account: it rewrote that
                    # account's org_id/status to the caller's org.
                    conn.rollback()
                else:
                    conn.commit()
                if skipped_role:
                    results.append({"email": email, "status": "skipped",
                                    "error": f"already a {skipped_role} — not added as a student"})
                else:
                    results.append({"email": email, "id": uid,
                                    "status": "created" if created else "exists",
                                    "password": password if created else None})
            except Exception as ex:
                conn.rollback()
                results.append({"email": email, "status": "failed", "error": str(ex)[:200]})
            finally:
                factory.return_connection_to_pool(pool, conn)

        return {
            "results": results,
            "count": len(results),
            "created": sum(1 for r in results if r["status"] == "created"),
            "existing": sum(1 for r in results if r["status"] == "exists"),
            "skipped": sum(1 for r in results if r["status"] == "skipped"),
            "failed": sum(1 for r in results if r["status"] == "failed"),
        }

    @app.post("/api/auth/invitations")
    def create_invitation(req: InvitationRequest, x_org_name: str = Header(...),
                          x_user_id: str = Header(...), x_role: str = Header(...)):
        """professor/admin mints a join code (plaintext returned once)."""
        _require(x_role, Role.PROFESSOR.value, Role.PLATFORM_ADMIN.value)
        code = secrets.token_urlsafe(9)
        d = deps()
        pool = d["pool"]
        _require_course_staff(pool, x_role, x_org_name, x_user_id, req.course_id)
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.org_id', %s, false)", (x_org_name,))
                cur.execute(
                    """INSERT INTO auth.invitation
                         (org_id, course_id, code_hash, capacity, expires_at)
                       VALUES (%s, %s, %s, %s,
                               COALESCE(%s, NOW() + INTERVAL '7 days'))
                       RETURNING id, expires_at""",
                    (x_org_name, req.course_id, _hash_code(code),
                     req.capacity, req.expires_at))
                row = cur.fetchone()
                inv_id, expires_at = str(row[0]), row[1]
                _audit(cur, "create_invitation", inv_id, x_org_name, x_user_id)
            conn.commit()
        finally:
            factory.return_connection_to_pool(pool, conn)
        # expires_at defaults to 7 days out when the caller didn't specify one.
        return {"id": inv_id, "code": code, "capacity": req.capacity,
                "expires_at": expires_at.isoformat() if expires_at else None}

    @app.post("/api/auth/invitations/redeem")
    def redeem(req: RedeemRequest, authorization: str = Header(None)):
        """Public at the middleware: validate the token, then provision atomically.

        The caller must present a valid Cognito access token but need not yet be a
        provisioned app_user — redemption is how they become one.
        """
        token = authorization[7:] if authorization and \
            authorization.startswith("Bearer ") else None
        if not token:
            raise HTTPException(status_code=401, detail="access token required")
        d = deps()
        try:
            claims = d["resolver"].validate_only(token)
        except Exception:
            raise HTTPException(status_code=401, detail="invalid token")
        sub, email = claims["sub"], claims.get("email", "")
        pool = d["pool"]
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT org_id, role, course_id "
                    "FROM auth.redeem_invitation(%s, %s, %s)",
                    (_hash_code(req.code), sub, email))
                row = cur.fetchone()
            conn.commit()
        except Exception as exc:
            conn.rollback()
            raise HTTPException(status_code=400, detail=str(exc).strip())
        finally:
            factory.return_connection_to_pool(pool, conn)
        org_id, role, course_id = row
        return {"orgId": str(org_id), "role": role,
                "courseId": str(course_id) if course_id else None}
