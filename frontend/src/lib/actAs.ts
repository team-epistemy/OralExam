// Admin act-as session (P-S-5.2): a platform_admin viewing/testing a professor's
// course. Kept in sessionStorage so it ends when the tab closes and never leaks
// into a normal professor/student session. The backend independently enforces
// access: view + test by default, and full professor scope only while the course
// has "Allow admin support" on (`editable`, mirrored from the course). This only
// drives UX — routing an admin into the professor view and hiding controls that
// would fail.

const KEY = 'actAs';

export interface ActAs {
  course_id: string;
  course_name: string;
  // True while the course has admin support on → edit controls are shown.
  editable?: boolean;
}

export function getActAs(): ActAs | null {
  const raw = sessionStorage.getItem(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ActAs;
  } catch {
    return null;
  }
}

export function setActAs(a: ActAs): void {
  sessionStorage.setItem(KEY, JSON.stringify(a));
}

export function clearActAs(): void {
  sessionStorage.removeItem(KEY);
}

// True when a READ-ONLY act-as session is active (optionally for a specific
// course) — i.e. edit controls should be hidden. An act-as on a course with admin
// support on is editable, so this returns false and the professor UI shows as-is.
export function isActAs(courseId?: string): boolean {
  const a = getActAs();
  return !!a && (!courseId || a.course_id === courseId) && !a.editable;
}

// Mirror the course's admin_support flag into the act-as session. Returns true if
// it changed (the caller re-renders so every isActAs() check picks it up).
export function syncActAsEditable(courseId: string, editable: boolean): boolean {
  const a = getActAs();
  if (!a || a.course_id !== courseId || !!a.editable === editable) return false;
  setActAs({ ...a, editable });
  return true;
}
