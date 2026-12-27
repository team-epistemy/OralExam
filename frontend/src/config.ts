// Base URL for the backend API. Empty string = same origin (deployed together).
// Override via VITE_API_URL for local dev against remote backend.
export const API_BASE_URL = import.meta.env.VITE_API_URL || '';

// Default organization name sent in request headers when none is specified.
export const DEFAULT_ORG = 'epistemy';

// Causal-branches view on the Performance tab. Kept behind a flag until the graph
// records which prerequisite links a professor has confirmed (the links shown are
// suggested, not confirmed). Enable with VITE_CAUSAL_BRANCHES=true.
export const CAUSAL_BRANCHES = import.meta.env.VITE_CAUSAL_BRANCHES === 'true';

// In-app path → URL under the SPA's base (production serves the app at /app/).
// Use for HARD navigations / shareable links; react-router's navigate()/<Link>
// already apply the basename. A bare "/professor/..." outside the base hits the
// backend instead of the SPA and fails its bearer-token auth with a 401.
export function appPath(path: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

// ── Assessment limits ────────────────────────────────────────────────────────
// Mirrors backend/constants.py (the server enforces them) — keep the two in step.

// Completed attempts a student gets when the professor hasn't set max_attempts.
export const DEFAULT_MAX_ATTEMPTS: Record<string, number> = { practice: 5, assignment: 1, exam: 1 };
export const MAX_ATTEMPTS_LIMIT = 500;
export function defaultAttemptsFor(assignmentType?: string | null): number {
  return DEFAULT_MAX_ATTEMPTS[assignmentType || 'assignment'] ?? DEFAULT_MAX_ATTEMPTS.assignment;
}

// Student answers per question (opening answer + follow-ups).
export const DEFAULT_MAX_TURNS = 5;
export const MAX_TURNS_LIMIT = 20;

// Course weeks a material can be assigned to; unassigned = MIN_MATERIAL_WEEK.
export const MIN_MATERIAL_WEEK = 0;
export const MAX_MATERIAL_WEEK = 30;

// Credential-free demo links ("Share as demo" mints with these defaults).
export const DEMO_LINK_DEFAULT_DAYS = 45;
export const DEMO_LINK_DEFAULT_ATTEMPTS = 50;

// ── Assignment form ──────────────────────────────────────────────────────────
// Bounds mirror backend/constants.py (MAX_QUESTION_COUNT, *_EXAM_MINUTES,
// *_ANSWER_TIME_LIMIT_S); the defaults are what the create form starts with.
export const MAX_QUESTION_COUNT = 50;
export const FORM_DEFAULT_QUESTION_COUNT = 8;
export const DEFAULT_EXAM_MINUTES = 30;
export const MIN_EXAM_MINUTES = 5;
export const MAX_EXAM_MINUTES = 180;
export const MIN_ANSWER_TIME_LIMIT_S = 15;
export const MAX_ANSWER_TIME_LIMIT_S = 1800;
export const ANSWER_TIME_LIMIT_STEP_S = 15;
export const FORM_DEFAULT_ANSWER_TIME_LIMIT_S = 120;

// ── Exam timer ───────────────────────────────────────────────────────────────
// Remaining time at which the countdown turns amber, then red.
export const TIMER_WARNING_SECONDS = 5 * 60;
export const TIMER_CRITICAL_SECONDS = 60;

// ── Professor dry-run drafts ─────────────────────────────────────────────────
// How often an open preview re-marks its draft alive, and when an un-beaten
// draft counts as abandoned (and is swept).
export const PREVIEW_HEARTBEAT_MS = 30_000;
export const PREVIEW_STALE_MS = 2 * 60_000;

// ── Agent simulations (admin) ────────────────────────────────────────────────
export const SIM_MAX_AGENTS = 10;               // backend SIM_MAX_AGENTS
export const SIM_FORM_DEFAULT_AGENTS = 5;
