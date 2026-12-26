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

// ── Causal-branches display helpers ─────────────────────────────────────────
import { levelOf, linkStyleOf, pathToReviewFirst, startingFocus, branchSentence,
  type BranchTopicStat, type BranchLinkStat } from './performance';

const topic = (over: Partial<BranchTopicStat>): BranchTopicStat => ({
  concept_id: 'x', label: 'X', week: 1, pct_mastered: 0.5, n_attempted: 100,
  low_evidence: false, weak: true, review_first: null, ...over });
const link = (over: Partial<BranchLinkStat>): BranchLinkStat => ({
  src: 'a', dst: 'x', label: 'likely_contributor', n: 150, weak_src: 80, weak_dst: 60,
  weak_both: 60, effect: 0.2, low: 0.1, held_back: 16, ...over });

describe('levelOf', () => {
  it('bands by % mastered with a symbol and word, never colour alone', () => {
    expect(levelOf(0.85).word).toBe('Solid');
    expect(levelOf(0.7).word).toBe('Okay');
    expect(levelOf(0.55).word).toBe('Shaky');
    expect(levelOf(0.3).word).toBe('Gap');
    expect(levelOf(0.85).symbol).toBeTruthy();
  });
  it('low evidence overrides to a no-score grey state', () => {
    expect(levelOf(0.1, true).word).toBe('Not enough evidence');
    expect(levelOf(0.1, true).symbol).toBe('');
  });
});

describe('linkStyleOf', () => {
  it('scales a likely_contributor 3–8 px by held_back', () => {
    expect(linkStyleOf('likely_contributor', 0, 20).width).toBe(3);
    expect(linkStyleOf('likely_contributor', 20, 20).width).toBe(8);
    expect(linkStyleOf('likely_contributor', 10, 20).width).toBeCloseTo(5.5);
  });
  it('dots not_enough_data and greys no_clear_link', () => {
    expect(linkStyleOf('not_enough_data', null, 20).dashed).toBe(true);
    expect(linkStyleOf('no_clear_link', null, 20)).toMatchObject({ color: '#A9A59B', dashed: false });
    expect(linkStyleOf('weak_together', null, 20).width).toBe(2.5);
  });
});

describe('startingFocus', () => {
  it('picks the weakest topic with a review_first, else the weakest', () => {
    const ts = [topic({ concept_id: 'a', pct_mastered: 0.4, review_first: null }),
                topic({ concept_id: 'b', pct_mastered: 0.5, review_first: 'a' })];
    expect(startingFocus(ts)).toBe('b');
    expect(startingFocus([topic({ concept_id: 'a', pct_mastered: 0.4, review_first: null })])).toBe('a');
    expect(startingFocus([])).toBeNull();
  });
});

describe('pathToReviewFirst', () => {
  it('walks strongest flagged links upstream, cycle-safe', () => {
    const links = [link({ src: 'r', dst: 'm', held_back: 30 }), link({ src: 'm', dst: 'f', held_back: 20 }),
                   link({ src: 'f', dst: 'r', label: 'no_clear_link' })];
    expect(pathToReviewFirst('f', links)).toEqual(['f', 'm', 'r']);
  });
});

describe('branchSentence (never says root cause / caused by / will fix)', () => {
  const L = (id: string) => ({ a: 'Regression', r: 'Foundations', x: 'X' }[id] ?? id);
  it('likely_contributor → review it first', () => {
    const s = branchSentence(topic({ concept_id: 'x', weak: true }), [link({ src: 'a', dst: 'x' })], L, 0.6);
    expect(s).toBe('Regression is a likely contributor. Review it first.');
  });
  it('adds the earliest-topic hint when review_first is further upstream', () => {
    const s = branchSentence(topic({ concept_id: 'x', weak: true, review_first: 'r' }),
      [link({ src: 'a', dst: 'x' })], L, 0.6);
    expect(s).toContain('Start with Foundations');
  });
  it('weak_together wording', () => {
    const s = branchSentence(topic({ concept_id: 'x', weak: true }),
      [link({ src: 'a', dst: 'x', label: 'weak_together' })], L, 0.6);
    expect(s).toBe('Students weak on Regression were often weak here too.');
  });
  it('all links lack data', () => {
    const s = branchSentence(topic({ concept_id: 'x', weak: true }),
      [link({ src: 'a', dst: 'x', label: 'not_enough_data' })], L, 0.6);
    expect(s).toBe('Not enough data to name a contributor.');
  });
  it('has earlier topics, none linked', () => {
    const s = branchSentence(topic({ concept_id: 'x', weak: true }),
      [link({ src: 'a', dst: 'x', label: 'no_clear_link' })], L, 0.6);
    expect(s).toBe('No clear link to an earlier topic. Review this topic directly.');
  });
  it('at or above target', () => {
    const s = branchSentence(topic({ concept_id: 'x', weak: false }), [], L, 0.6);
    expect(s).toBe('Nothing to review here. The class is at or above 60%.');
  });
});
