// Per-student roster ordering for the professor's view (P-P-3.1).

// Order the roster LOWEST mastery first — the students who need attention lead.
// Ungraded rows (overall_eds == null) sort to the end. Stable, non-mutating.
export function orderSessionsLowestFirst<T extends { overall_eds: number | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const av = a.overall_eds;
    const bv = b.overall_eds;
    if (av == null && bv == null) return 0;
    if (av == null) return 1; // nulls last
    if (bv == null) return -1;
    return av - bv; // ascending => lowest mastery first
  });
}
