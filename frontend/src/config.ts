// Base URL for the backend API. Empty string = same origin (deployed together).
// Override via VITE_API_URL for local dev against remote backend.
export const API_BASE_URL = import.meta.env.VITE_API_URL || '';

// Default organization name sent in request headers when none is specified.
export const DEFAULT_ORG = 'epistemy';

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
