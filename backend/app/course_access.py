"""Course membership: who may act on a course (co-instructors, GSIs).

`course_member` (migration_030) is the single source of truth for course access.
`course.created_by` is kept as historical attribution only — never for access.

Roles: 'instructor' and 'gsi'. For now BOTH carry the same, full course scope;
GSI-specific restrictions (PRD G-S-1.3) come later via `require_course_access(...,
roles=...)` without a schema change.

Import-light (no fastapi) so unit tests can import it directly. Every function takes
a DB cursor already bound to the caller's tenant (repo.set_tenant ran first), so the
org RLS policy still applies on top of these checks.
"""
from __future__ import annotations

import contextvars
from typing import Optional

from backend.api.service import AuthorizationError
from backend.models import Role  # import-light enum (no fastapi)

COURSE_ROLES = ("instructor", "gsi")
# Roles with full course scope today. Narrow this per-action later for GSIs.
FULL_ACCESS_ROLES = COURSE_ROLES

# Entities that belong to exactly one course: kind -> (table, id column).
_ENTITY_TABLES = {
    "assignment": ("assignment", "assignment_id"),
    "question": ("question", "question_id"),
    "question_set": ("question_set", "question_set_id"),
    "material": ("material", "material_id"),
    "material_version": ("material_version", "material_version_id"),
    "class_session": ("class_session", "session_id"),
}

_MEMBER_JOIN = """FROM course_member cm
                  JOIN auth.app_user u ON u.id = cm.app_user_id
                 WHERE cm.course_id = {course_col}
                   AND lower(u.email) = lower(%s)"""


# "METHOD /path" of the request being served — set by the auth middleware so an
# admin-support access can be audited with the action that triggered it. Copied
# into the threadpool with the rest of the context, so sync handlers see it.
REQUEST_LABEL: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "epistemy_request_label", default=None)
# Courses already audited for this request (one audit row per request + course).
_AUDITED: contextvars.ContextVar[Optional[set]] = contextvars.ContextVar(
    "epistemy_admin_audited", default=None)


def admin_support_enabled(cur, course_id: str) -> bool:
    """True when the course has 'Allow admin support' switched on (migration_037).
    Guarded on the column so it is safe (False) on an un-migrated DB."""
    cur.execute("""SELECT 1 FROM information_schema.columns
                   WHERE table_name='course' AND column_name='admin_support'""")
    if cur.fetchone() is None:
        return False
    cur.execute("SELECT admin_support FROM course WHERE course_id = %s::uuid", (str(course_id),))
    row = cur.fetchone()
    return bool(row and row[0])


def set_admin_support(cur, caller, course_id: str, enabled: bool) -> None:
    """Switch admin support on/off for a course. Caller access is checked by the
    route (professor member, or platform_admin). Audited."""
    cur.execute("UPDATE course SET admin_support = %s WHERE course_id = %s::uuid",
                (bool(enabled), str(course_id)))
    _audit(cur, caller, "course.admin_support." + ("on" if enabled else "off"),
           str(course_id), {})


def _audit_admin_support_access(cur, caller, course_id: str) -> None:
    """One audit row per request per course when a platform_admin acts on a course
    through admin support (i.e. outside view/test act-as). Written on the request's
    own cursor, so it commits with the change it records."""
    label = REQUEST_LABEL.get()
    seen = _AUDITED.get()
    if seen is None:
        seen = set()
        _AUDITED.set(seen)
    key = (label, str(course_id))
    if key in seen:
        return
    seen.add(key)
    _audit(cur, caller, "admin_support.access", str(course_id), {"request": label})


def member_filter_sql(course_col: str = "c.course_id") -> str:
    """SQL predicate: the caller (one %s = caller email) is a member of the course in
    `course_col`. Use in list queries in place of `created_by = %s`."""
    return "EXISTS (SELECT 1 " + _MEMBER_JOIN.format(course_col=course_col) + ")"


def course_role(cur, course_id: str, email: str) -> Optional[str]:
    """The caller's role on the course, or None if not a member."""
    cur.execute("SELECT cm.role " + _MEMBER_JOIN.format(course_col="%s::uuid"),
                (course_id, email))
    row = cur.fetchone()
    return row[0] if row else None


def require_course_access(cur, caller, course_id: Optional[str],
                          roles=FULL_ACCESS_ROLES, allow_admin: bool = False) -> str:
    """Raise AuthorizationError (-> 403) unless the caller holds one of `roles` on
    the course. Returns the role. A missing course is indistinguishable from a
    course the caller can't see (no existence leak).

    ``allow_admin`` is the P-S-5.2 act-as opt-in: when True, a platform_admin
    reaches the course for view/test without being a member (returns the sentinel
    role 'platform_admin'). It is OFF by default, so routes that don't pass it
    (every edit/destructive route) block admins — UNLESS the course has admin
    support switched on, in which case a platform_admin gets full professor scope
    on that one course, and each such access is audited. RLS still scopes the admin
    to their own org, so this never crosses a tenant boundary."""
    if not course_id:
        raise AuthorizationError("course not found or not accessible")
    if getattr(caller, "role", None) == Role.PLATFORM_ADMIN:
        if allow_admin:
            return "platform_admin"
        if admin_support_enabled(cur, course_id):
            _audit_admin_support_access(cur, caller, course_id)
            return "platform_admin"
        raise AuthorizationError("course not found or not accessible")
    role = course_role(cur, course_id, caller.user_id)
    if role not in roles:
        raise AuthorizationError("course not found or not accessible")
    return role


def course_id_for(cur, kind: str, entity_id: str) -> Optional[str]:
    """The course an entity belongs to (None if it doesn't exist in this tenant).
    `kind` is a key of _ENTITY_TABLES."""
    table, col = _ENTITY_TABLES[kind]
    cur.execute(f"SELECT course_id FROM {table} WHERE {col}::text = %s", (str(entity_id),))
    row = cur.fetchone()
    return str(row[0]) if row and row[0] else None


def require_entity_access(cur, caller, kind: str, entity_id: str,
                          roles=FULL_ACCESS_ROLES, allow_admin: bool = False) -> str:
    """Resolve the entity's course and require access to it. Returns the course_id."""
    course_id = course_id_for(cur, kind, entity_id)
    require_course_access(cur, caller, course_id, roles, allow_admin=allow_admin)
    return course_id


def add_creator_membership(cur, org_id: str, course_id: str, email: Optional[str]) -> None:
    """On course creation: make the creator an instructor. No-op if the email has no
    app_user (dev/offline callers) or the row already exists."""
    if not email:
        return
    cur.execute(
        """INSERT INTO course_member (course_id, app_user_id, org_id, role)
           SELECT %s::uuid, u.id, %s::uuid, 'instructor'
             FROM auth.app_user u
            WHERE lower(u.email) = lower(%s) AND u.org_id = %s::uuid
           ON CONFLICT (course_id, app_user_id) DO NOTHING""",
        (course_id, org_id, email, org_id))


def list_members(cur, course_id: str) -> list:
    """Members of a course: [{app_user_id, email, role, created_at}], instructors first."""
    cur.execute(
        """SELECT u.id::text, u.email, cm.role, cm.created_at
             FROM course_member cm JOIN auth.app_user u ON u.id = cm.app_user_id
            WHERE cm.course_id = %s::uuid
            ORDER BY (cm.role = 'instructor') DESC, lower(u.email)""",
        (course_id,))
    return [{"app_user_id": r[0], "email": r[1], "role": r[2],
             "created_at": r[3].isoformat() if r[3] else None} for r in cur.fetchall()]


def add_member(cur, caller, course_id: str, email: str, role: str) -> dict:
    """Add (or re-role) a member by email. The email must belong to an existing
    professor-role account in this org; students can't be made course staff.
    Caller must already have access (checked here). Audited."""
    require_course_access(cur, caller, course_id)
    if role not in COURSE_ROLES:
        raise ValueError(f"role must be one of {COURSE_ROLES}")
    email = (email or "").strip()
    # Explicit org + role filter (don't rely on app_user RLS, which isn't FORCEd),
    # and LIMIT 1 because app_user.email isn't UNIQUE.
    cur.execute("SELECT id::text FROM auth.app_user"
                " WHERE lower(email) = lower(%s) AND org_id = %s::uuid"
                "   AND role = 'professor' AND status <> 'disabled'"
                " ORDER BY created_at LIMIT 1", (email, caller.org_id))
    row = cur.fetchone()
    if not row:
        raise ValueError("no staff (professor-role) account with that email in this "
                         "organization; ask a platform admin to create it first")
    user_id = row[0]
    _lock_course(cur, course_id)
    if role != "instructor":
        _refuse_if_last_instructor(cur, course_id, user_id)   # a downgrade is a removal
    cur.execute(
        """INSERT INTO course_member (course_id, app_user_id, org_id, role, added_by)
           SELECT %s::uuid, %s::uuid, c.org_id, %s, %s
             FROM course c WHERE c.course_id = %s::uuid
           ON CONFLICT (course_id, app_user_id) DO UPDATE SET role = EXCLUDED.role""",
        (course_id, user_id, role, _caller_id(cur, caller), course_id))
    _audit(cur, caller, "course_member.add", course_id, {"email": email, "role": role})
    return {"app_user_id": user_id, "email": email, "role": role}


def remove_member(cur, caller, course_id: str, app_user_id: str) -> None:
    """Remove a member. Refuses to remove the last instructor. Audited."""
    require_course_access(cur, caller, course_id)
    _lock_course(cur, course_id)
    cur.execute("SELECT role FROM course_member WHERE course_id = %s::uuid"
                " AND app_user_id = %s::uuid", (course_id, app_user_id))
    if not cur.fetchone():
        raise ValueError("not a member of this course")
    _refuse_if_last_instructor(cur, course_id, app_user_id)
    cur.execute("DELETE FROM course_member WHERE course_id = %s::uuid"
                " AND app_user_id = %s::uuid", (course_id, app_user_id))
    _audit(cur, caller, "course_member.remove", course_id, {"app_user_id": app_user_id})


def _lock_course(cur, course_id: str) -> None:
    """Serialize membership changes per course (held until the txn commits), so two
    instructors removing/downgrading each other at once can't both pass the
    last-instructor check and leave the course with no one."""
    cur.execute("SELECT 1 FROM course WHERE course_id = %s::uuid FOR UPDATE", (course_id,))


def _refuse_if_last_instructor(cur, course_id: str, app_user_id: str) -> None:
    """ValueError if `app_user_id` is the course's only instructor."""
    cur.execute("SELECT count(*) FILTER (WHERE role = 'instructor'),"
                "       bool_or(app_user_id = %s::uuid AND role = 'instructor')"
                "  FROM course_member WHERE course_id = %s::uuid",
                (app_user_id, course_id))
    n_instructors, is_instructor = cur.fetchone()
    if is_instructor and (n_instructors or 0) <= 1:
        raise ValueError("a course must keep at least one instructor")


def _caller_id(cur, caller) -> Optional[str]:
    """The caller's app_user id in their org (None for dev/offline callers)."""
    cur.execute("SELECT id::text FROM auth.app_user WHERE lower(email) = lower(%s)"
                " AND org_id = %s::uuid ORDER BY created_at LIMIT 1",
                (caller.user_id, caller.org_id))
    row = cur.fetchone()
    return row[0] if row else None


def _audit(cur, caller, action: str, course_id: str, meta: dict) -> None:
    import json
    cur.execute(
        """INSERT INTO auth.audit_log (actor_user_id, action, target, org_id, meta)
           VALUES (%s, %s, %s, %s::uuid, %s::jsonb)""",
        (_caller_id(cur, caller), action, f"course:{course_id}", caller.org_id,
         json.dumps(meta)))
