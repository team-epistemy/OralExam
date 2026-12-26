// Pure layout for the causal-branches graph. No React, no DOM.
// Column 0 is the topic in focus. Negative columns are what it builds on, positive
// columns are what builds on it. Large branches stay readable: at most five columns
// and three topics in each, weakest first.

export interface BranchTopic { id: string; pct: number }
export interface BranchLink { src: string; dst: string }
export interface PlacedTopic { id: string; col: number; x: number; y: number; size: number }
export interface BranchLayout {
  placed: PlacedTopic[];
  links: BranchLink[];                       // only links between placed topics, left to right
  hidden: { col: number; x: number; count: number }[];   // "+N more" per column
}

export const GRAPH = { width: 868, centerY: 226, maxCols: 5, maxRows: 3, maxSteps: 3 };

// Longest path within `limit` steps, so a link never points backwards. Cycle-safe.
function steps(focus: string, next: Map<string, string[]>, limit: number): Map<string, number> {
  const depth = new Map<string, number>();
  let ring = new Set([focus]);
  for (let k = 1; k <= limit && ring.size; k++) {
    const out = new Set<string>();
    for (const id of ring) for (const n of next.get(id) ?? []) if (n !== focus) out.add(n);
    for (const id of out) depth.set(id, k);
    ring = out;
  }
  return depth;
}

/** `pathToReview`: the topics from the focus up to its "review first" topic. Always kept. */
export function layoutBranch(focus: string, topics: BranchTopic[], links: BranchLink[], pathToReview: string[] = []): BranchLayout {
  const pct = new Map(topics.map((t) => [t.id, t.pct]));
  const known = links.filter((l) => pct.has(l.src) && pct.has(l.dst) && l.src !== l.dst);
  const parents = new Map<string, string[]>(), children = new Map<string, string[]>();
  for (const l of known) {
    parents.set(l.dst, [...(parents.get(l.dst) ?? []), l.src]);
    children.set(l.src, [...(children.get(l.src) ?? []), l.dst]);
  }

  const col = new Map<string, number>([[focus, 0]]);
  const up = steps(focus, parents, GRAPH.maxSteps);
  const deepest = Math.max(0, ...up.values());
  for (const [id, k] of up) col.set(id, -k);
  for (const [id, k] of steps(focus, children, Math.min(GRAPH.maxSteps, GRAPH.maxCols - 1 - deepest))) {
    if (!col.has(id)) col.set(id, k);
  }

  const cols = new Map<number, string[]>();
  for (const [id, c] of col) cols.set(c, [...(cols.get(c) ?? []), id]);
  const onPath = new Set(pathToReview);
  const hiddenCount = new Map<number, number>();
  for (const [c, ids] of cols) {
    const keep = [...ids].sort((a, b) =>
      Number(onPath.has(b)) - Number(onPath.has(a)) || pct.get(a)! - pct.get(b)! || a.localeCompare(b)).slice(0, GRAPH.maxRows);
    if (ids.length > keep.length) hiddenCount.set(c, ids.length - keep.length);
    cols.set(c, keep);
  }

  const keys = [...cols.keys()].sort((a, b) => a - b);
  // Order each column by the topics it links to, working out from the focus: fewer crossings.
  for (const c of [...keys].sort((a, b) => Math.abs(a) - Math.abs(b))) {
    if (c === 0) continue;
    const inner = cols.get(c < 0 ? c + 1 : c - 1) ?? [];
    const next = c < 0 ? children : parents;
    const mean = (id: string) => {
      const at = (next.get(id) ?? []).map((n) => inner.indexOf(n)).filter((i) => i >= 0);
      return at.length ? at.reduce((t, i) => t + i, 0) / at.length : inner.length;
    };
    cols.get(c)!.sort((a, b) => mean(a) - mean(b) || Number(onPath.has(b)) - Number(onPath.has(a)) || a.localeCompare(b));
  }

  const gap = Math.min(270, 672 / Math.max(1, keys.length - 1));
  const xOf = (c: number) => GRAPH.width / 2 + (keys.indexOf(c) - (keys.length - 1) / 2) * gap;
  const placed: PlacedTopic[] = keys.flatMap((c) => {
    const ids = cols.get(c)!;
    const step = ids.length > 2 ? 150 : 190;
    return ids.map((id, i) => ({
      id, col: c, x: xOf(c), y: GRAPH.centerY + (i - (ids.length - 1) / 2) * step,
      size: c === 0 ? 112 : Math.abs(c) === 1 ? 84 : 68,
    }));
  });
  const at = new Map(placed.map((p) => [p.id, p.col]));
  return {
    placed,
    links: known.filter((l) => at.has(l.src) && at.has(l.dst) && at.get(l.src)! < at.get(l.dst)!),
    hidden: [...hiddenCount].map(([c, count]) => ({ col: c, x: xOf(c), count })),
  };
}
