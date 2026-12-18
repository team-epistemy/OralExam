import { describe, it, expect } from 'vitest';
import { orderSessionsLowestFirst } from './roster';

describe('orderSessionsLowestFirst', () => {
  it('orders lowest mastery first, ungraded last (P-P-3.1)', () => {
    const rows = [
      { student_id: 'a', overall_eds: 80 },
      { student_id: 'b', overall_eds: null },
      { student_id: 'c', overall_eds: 20 },
      { student_id: 'd', overall_eds: 50 },
    ];
    const out = orderSessionsLowestFirst(rows);
    expect(out.map((r) => r.student_id)).toEqual(['c', 'd', 'a', 'b']);
  });

  it('does not mutate the input', () => {
    const rows = [{ overall_eds: 2 }, { overall_eds: 1 }];
    const copy = [...rows];
    orderSessionsLowestFirst(rows);
    expect(rows).toEqual(copy);
  });
});
