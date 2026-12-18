import { describe, it, expect } from 'vitest';
import { summarizeClassView, orderDrillSeries, type CoursePerformance, type SubtopicDrill } from './performance';

function perf(over: Partial<CoursePerformance>): CoursePerformance {
  return { practice_takers: 30, bar: 0.5, aspects: [], topics: [], ...over };
}

describe('summarizeClassView', () => {
  it('shows a participation warning when not representative (P-P-5.2)', () => {
    const s = summarizeClassView(perf({ practice_takers: 4, min_participants: 25, representative: false }));
    expect(s.participationWarning).toContain('4');
    expect(s.participationWarning).toContain('25');
    expect(s.participationWarning).toMatch(/not be representative/);
  });

  it('no warning when representative', () => {
    const s = summarizeClassView(perf({ representative: true, min_participants: 25 }));
    expect(s.participationWarning).toBeNull();
  });

  it('reports class-even and suppresses the gap list (P-P-1.2)', () => {
    const s = summarizeClassView(perf({
      class_even: true,
      gaps: [{ label: 'X' } as any],   // even if the API sent gaps, an even class hides them
      representative: true,
    }));
    expect(s.even).toBe(true);
    expect(s.evenMessage).toMatch(/even/);
    expect(s.gaps).toEqual([]);
  });

  it('surfaces the top gaps when not even (P-P-1.1)', () => {
    const gaps = [
      { label: 'CAPM', pct_mastered: 0.1 },
      { label: 'Bonds', pct_mastered: 0.3 },
    ] as any;
    const s = summarizeClassView(perf({ class_even: false, gaps, representative: true }));
    expect(s.even).toBe(false);
    expect(s.gaps.map((g) => g.label)).toEqual(['CAPM', 'Bonds']);
  });
});

describe('orderDrillSeries', () => {
  it('orders a sub-topic series by the chronological module list (P-P-1.4)', () => {
    const sub = {
      label: 'NPV',
      by_module: [
        { module: 'M2', pct_mastered: 0.5, avg_mastered: 0.5, n_students: 3 },
        { module: 'M1', pct_mastered: 0.1, avg_mastered: 0.1, n_students: 3 },
      ],
    } as SubtopicDrill;
    const ordered = orderDrillSeries(sub, ['M1', 'M2', 'M3']);
    expect(ordered.map((m) => m.module)).toEqual(['M1', 'M2']);
  });
});
