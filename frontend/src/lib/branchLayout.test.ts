import { describe, it, expect } from 'vitest';
import { layoutBranch, GRAPH } from './branchLayout';

const T = (o: Record<string, number>) => Object.entries(o).map(([id, pct]) => ({ id, pct }));
const L = (...p: string[]) => p.map((s) => { const [src, dst] = s.split('>'); return { src, dst }; });
const col = (r: ReturnType<typeof layoutBranch>, id: string) => r.placed.find((p) => p.id === id)?.col;

describe('layoutBranch', () => {
  it('puts prerequisites left, dependents right, and leaves unrelated topics out', () => {
    const r = layoutBranch('b', T({ a: 0.5, b: 0.4, c: 0.3, other: 0.9 }), L('a>b', 'b>c'));
    expect([col(r, 'a'), col(r, 'b'), col(r, 'c')]).toEqual([-1, 0, 1]);
    expect(col(r, 'other')).toBeUndefined();
  });

  it('never points a link backwards when a shortcut link exists', () => {
    const r = layoutBranch('c', T({ a: 0.5, b: 0.5, c: 0.5 }), L('a>b', 'b>c', 'a>c'));
    expect(col(r, 'a')).toBe(-2);
    expect(r.links).toHaveLength(3);
  });

  it('caps a column at three, keeps the weakest and the path to the review topic', () => {
    const r = layoutBranch('f', T({ f: 0.4, p1: 0.9, p2: 0.2, p3: 0.3, p4: 0.35, p5: 0.8 }),
      L('p1>f', 'p2>f', 'p3>f', 'p4>f', 'p5>f'), ['f', 'p1']);
    expect(r.placed.filter((p) => p.col === -1).map((p) => p.id).sort()).toEqual(['p1', 'p2', 'p3']);
    expect(r.hidden).toEqual([expect.objectContaining({ col: -1, count: 2 })]);
  });

  it('shows at most five columns and stays inside the frame', () => {
    const ids = 'abcdefghi'.split('');
    const r = layoutBranch('e', T(Object.fromEntries(ids.map((i) => [i, 0.5]))), L('a>b', 'b>c', 'c>d', 'd>e', 'e>f', 'f>g', 'g>h', 'h>i'));
    expect(new Set(r.placed.map((p) => p.col)).size).toBeLessThanOrEqual(GRAPH.maxCols);
    for (const p of r.placed) {
      expect(p.x - p.size / 2).toBeGreaterThanOrEqual(0);
      expect(p.x + p.size / 2).toBeLessThanOrEqual(GRAPH.width);
    }
  });

  it('survives cycles and self links', () => {
    const r = layoutBranch('a', T({ a: 0.5, b: 0.5 }), L('a>b', 'b>a', 'a>a'));
    expect(r.placed.map((p) => p.id).sort()).toEqual(['a', 'b']);
  });

  it('handles a topic with no links', () => {
    expect(layoutBranch('a', T({ a: 0.5 }), []).placed).toHaveLength(1);
  });
});
