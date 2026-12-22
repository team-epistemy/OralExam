"""Admin act-as course access (P-S-5.2).

A platform_admin may reach a professor's course for VIEW + TEST, but only where a
route opts in with allow_admin=True. By default admins are still blocked, so
destructive routes (publish / settings / flag-create / material upload) keep
rejecting them — act-as is not impersonation. Non-member professors are never
admitted, with or without the opt-in. These pin the gate semantics directly on the
pure course_access layer (no fastapi / AWS needed)."""
import pytest

from backend.app.course_access import require_course_access, require_entity_access
from backend.api.service import AuthorizationError
from backend.models import Caller, Role


class _Cursor:
    """Returns `rows` in order for course_role lookups; records nothing else."""
    def __init__(self, rows=()):
        self._rows = list(rows)

    def execute(self, sql, params=None):
        pass

    def fetchone(self):
        return self._rows.pop(0) if self._rows else None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


def _caller(role):
    return Caller(user_id="x@x.edu", org_id="org-1", role=role)


def test_admin_denied_by_default():
    # No allow_admin: the admin is treated like anyone else → not a member → 403.
    with pytest.raises(AuthorizationError):
        require_course_access(_Cursor([None]), _caller(Role.PLATFORM_ADMIN), "c1")


def test_admin_allowed_only_with_opt_in():
    # allow_admin short-circuits before the membership lookup.
    role = require_course_access(_Cursor(), _caller(Role.PLATFORM_ADMIN), "c1", allow_admin=True)
    assert role == "platform_admin"


def test_non_member_professor_denied_even_with_opt_in():
    # The opt-in is admin-only; a professor still needs real membership.
    with pytest.raises(AuthorizationError):
        require_course_access(_Cursor([None]), _caller(Role.PROFESSOR), "c1", allow_admin=True)


def test_member_professor_still_allowed():
    role = require_course_access(_Cursor([("instructor",)]), _caller(Role.PROFESSOR), "c1")
    assert role == "instructor"


def test_missing_course_denied_even_for_admin():
    with pytest.raises(AuthorizationError):
        require_course_access(_Cursor(), _caller(Role.PLATFORM_ADMIN), None, allow_admin=True)


def test_entity_access_threads_the_opt_in():
    # require_entity_access resolves the entity's course then applies the same rule;
    # the first fetch is the course id, which the admin opt-in then clears.
    cur = _Cursor([("course-9",)])
    assert require_entity_access(cur, _caller(Role.PLATFORM_ADMIN), "assignment", "a1",
                                 allow_admin=True) == "course-9"
