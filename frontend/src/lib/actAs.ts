// Admin act-as session (P-S-5.2): a platform_admin viewing/testing a professor's
// course. Kept in sessionStorage so it ends when the tab closes and never leaks
// into a normal professor/student session. The backend independently enforces
// view + test (destructive routes still 403 an admin); this only drives UX —
// routing an admin into the professor view and hiding controls that would fail.

const KEY = 'actAs';

export interface ActAs {
  course_id: string;
  course_name: string;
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

// True when an act-as session is active (optionally for a specific course).
export function isActAs(courseId?: string): boolean {
  const a = getActAs();
  return !!a && (!courseId || a.course_id === courseId);
}
