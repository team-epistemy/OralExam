import { get } from './client';

export interface AspectStat {
  key: string;
  label: string;
  description: string;
  pct_students: number; // 0..1 — share of students at/above the mastery bar
  avg_score: number;    // 0..1 — class average for this aspect
}

export interface TopicStat {
  concept_id?: string;  // raw id — used for flagging / drill (P-P-4.1)
  label: string;
  pct_students: number; // back-compat alias for pct_named
  avg_score: number;    // back-compat alias for avg_named
  pct_named: number;    // share who recalled the topic's concepts (node_score >= bar)
  avg_named: number;
  pct_mastered: number; // share who demonstrated it on the full EDS rubric (>= bar)
  avg_mastered: number;
  n_attempted: number;
  band?: 'well_understood' | 'developing' | 'needs_revision';  // heat-map band (by mastery)
  low_evidence?: boolean;  // too few responses to trust the %
}

export interface CoursePerformance {
  practice_takers: number;
  bar: number;
  gap_target?: number;
  aspects: AspectStat[];
  topics: TopicStat[];
  gaps?: TopicStat[];          // top-3 weakest topics below target (P-P-1.1)
  class_even?: boolean;        // no meaningful spread between topics (P-P-1.2)
  spread?: number;
  representative?: boolean;    // practice_takers >= min_participants (P-P-5.2)
  min_participants?: number;
}

// Participation pull (T-I-1.1): unique starters / completers / repeat users,
// separable per check and across checks over time.
export interface ParticipationCheck {
  assignment_id: string;
  assignment_title: string;
  starters: number;
  completers: number;
  repeat: number;
  completion_rate: number; // 0..1
}
export interface CourseParticipation {
  checks: ParticipationCheck[];
  totals: { checks: number; unique_students: number; returning_students: number };
}
export function getCourseParticipation(courseId: string): Promise<CourseParticipation> {
  return get<CourseParticipation>(`/api/courses/${courseId}/participation`);
}

// Anonymized class performance on the course's practice tests (professor only).
export function getCoursePerformance(courseId: string): Promise<CoursePerformance> {
  return get<CoursePerformance>(`/api/courses/${courseId}/performance`);
}

// ── Sub-topic drill across modules (P-P-1.4) ────────────────────────────────
export interface ModuleStat {
  module: string;
  pct_mastered: number;
  avg_mastered: number;
  n_students: number;
  low_evidence?: boolean;
}
export interface SubtopicDrill {
  label: string;
  pct_mastered: number;
  avg_mastered: number;
  n_attempted: number;
  band?: 'well_understood' | 'developing' | 'needs_revision';
  low_evidence?: boolean;
  by_module: ModuleStat[];
}
export interface CourseDrill {
  subtopics: SubtopicDrill[];
  modules: string[];   // module labels in chronological order
}

export function getCourseDrill(courseId: string): Promise<CourseDrill> {
  return get<CourseDrill>(`/api/courses/${courseId}/performance/drill`);
}

// Order a sub-topic's per-module series chronologically (unit-tested).
export function orderDrillSeries(sub: SubtopicDrill, modules: string[]): ModuleStat[] {
  const idx = new Map(modules.map((m, i) => [m, i] as const));
  return [...sub.by_module].sort((a, b) => (idx.get(a.module) ?? 1e9) - (idx.get(b.module) ?? 1e9));
}

export interface ClassViewSummary {
  participationWarning: string | null;  // P-P-5.2: shown when the sample is too small
  even: boolean;                        // P-P-1.2: no standout gaps
  evenMessage: string | null;
  gaps: TopicStat[];                    // P-P-1.1: top-3 weakest (empty when even)
}

// Pure display logic for the class view (unit-tested): decides the participation
// warning, the "class is even" message, and the top-gaps list from the API payload.
export function summarizeClassView(perf: CoursePerformance): ClassViewSummary {
  const n = perf.practice_takers ?? 0;
  const minN = perf.min_participants ?? 0;
  const representative = perf.representative !== false;
  const participationWarning = representative
    ? null
    : `Low participation: ${n}${minN ? ` of ${minN} needed` : ''} — results may not be representative.`;
  const even = perf.class_even === true;
  return {
    participationWarning,
    even,
    evenMessage: even ? 'The class is even across topics — no standout gaps.' : null,
    gaps: even ? [] : (perf.gaps ?? []),
  };
}

// ── Causal branches (P-P-2.x) ───────────────────────────────────────────────
// A prerequisite map for the Performance tab: which earlier topic to review first
// and whether the class data backs it. Payload comes from build_branches() — the
// view only presents it. See backend/app/causal_links.py for the statistics.
export type LinkLabel = 'likely_contributor' | 'weak_together' | 'no_clear_link' | 'not_enough_data';

export interface BranchTopicStat {
  concept_id: string;
  label: string;
  week: number | null;
  pct_mastered: number;        // 0..1 — out of students who ATTEMPTED this topic
  n_attempted: number;
  low_evidence: boolean;
  weak: boolean;               // below target, enough evidence
  review_first: string | null; // concept_id to review before this one, or null
}

export interface BranchLinkStat {
  src: string;
  dst: string;
  label: LinkLabel;
  // counts/stats are null for small groups (not_enough_data), to protect privacy
  n: number | null;
  weak_src: number | null;
  weak_dst: number | null;
  weak_both: number | null;
  effect: number | null;       // extra P(weak on dst | weak on src), holding others fixed
  low: number | null;          // low end of the 90% range
  held_back: number | null;    // students this link appears to hold back
}

export interface CourseBranches {
  participants: number;
  representative: boolean;      // participants >= min_participants
  min_participants: number;
  target: number;              // weak-topic bar for this view, e.g. 0.6
  n_weeks: number;
  groups: { from: number; to: number }[];
  topics: BranchTopicStat[];
  links: BranchLinkStat[];
  review_first_overall: string | null;
}

export function getCourseBranches(courseId: string): Promise<CourseBranches> {
  return get<CourseBranches>(`/api/courses/${courseId}/performance/branches`);
}

// ── Pure display helpers (unit-tested) ──────────────────────────────────────
export interface Level { symbol: string; word: string; fill: string; border: string; textIn: string; label: string; }

/** Level band for a topic by % mastered. `low_evidence` overrides to a grey, no-score state. */
export function levelOf(pctMastered: number, lowEvidence = false): Level {
  if (lowEvidence)
    return { symbol: '', word: 'Not enough evidence', fill: '#EFF1F3', border: '#A9A59B', textIn: '#6B6355', label: '#6B6355' };
  const v = pctMastered * 100;
  if (v >= 80) return { symbol: '✓', word: 'Solid', fill: '#E4EEF8', border: '#2F6FB0', textIn: '#1F5A94', label: '#1F5A94' };
  if (v >= 60) return { symbol: '–', word: 'Okay', fill: '#EFF1F3', border: '#8794A1', textIn: '#4E5966', label: '#4E5966' };
  if (v >= 50) return { symbol: '!', word: 'Shaky', fill: '#E39A2D', border: '#E39A2D', textIn: '#1B1B1F', label: '#8A5200' };
  return { symbol: '✕', word: 'Gap', fill: '#A8321F', border: '#A8321F', textIn: '#FFFFFF', label: '#952B1A' };
}

export interface LinkStyle { color: string; width: number; dashed: boolean; }

/** SVG line style for a link by its label. `maxHeldBack` scales contributor thickness (3–8 px). */
export function linkStyleOf(label: LinkLabel, heldBack: number | null, maxHeldBack: number): LinkStyle {
  if (label === 'likely_contributor') {
    const frac = maxHeldBack > 0 ? Math.min(1, (heldBack ?? 0) / maxHeldBack) : 0;
    return { color: '#1B1B1F', width: 3 + 5 * frac, dashed: false };
  }
  if (label === 'weak_together') return { color: '#1B1B1F', width: 2.5, dashed: false };
  if (label === 'no_clear_link') return { color: '#A9A59B', width: 1.5, dashed: false };
  return { color: '#A9A59B', width: 1.5, dashed: true }; // not_enough_data
}

/** The chain of concept_ids from a focus topic up to its review-first topic, following
 *  the strongest flagged incoming link at each step. Cycle-safe. Used to keep the path
 *  on screen when a column is capped. Returns [focus, ...upstream]. */
export function pathToReviewFirst(focus: string, links: BranchLinkStat[]): string[] {
  const flagged = links.filter((l) => l.label === 'likely_contributor' || l.label === 'weak_together');
  const bestInto = new Map<string, BranchLinkStat>();
  for (const l of flagged) {
    const cur = bestInto.get(l.dst);
    if (!cur || (l.held_back ?? 0) > (cur.held_back ?? 0)) bestInto.set(l.dst, l);
  }
  const path = [focus];
  const seen = new Set(path);
  let at = focus;
  while (bestInto.has(at) && !seen.has(bestInto.get(at)!.src)) {
    at = bestInto.get(at)!.src;
    path.push(at);
    seen.add(at);
  }
  return path;
}

/** Starting focus: the weakest topic whose review_first is set, else the weakest topic. */
export function startingFocus(topics: BranchTopicStat[]): string | null {
  if (topics.length === 0) return null;
  const byWeakest = [...topics].sort((a, b) => a.pct_mastered - b.pct_mastered || a.concept_id.localeCompare(b.concept_id));
  return (byWeakest.find((t) => t.review_first) ?? byWeakest[0]).concept_id;
}

/** The one sentence under the side-panel heading (brief wording table). Never says
 *  "root cause", "caused by" or "will fix". `labelOf` maps concept_id → display label. */
export function branchSentence(
  focus: BranchTopicStat,
  links: BranchLinkStat[],
  labelOf: (id: string) => string,
  target: number,
): string {
  const pct = Math.round(target * 100);
  if (!focus.weak) return `Nothing to review here. The class is at or above ${pct}%.`;

  const incoming = links.filter((l) => l.dst === focus.concept_id);
  if (incoming.length === 0) return 'No clear link to an earlier topic. Review this topic directly.';

  const flagged = incoming
    .filter((l) => l.label === 'likely_contributor' || l.label === 'weak_together')
    .sort((a, b) => (b.held_back ?? 0) - (a.held_back ?? 0));

  if (flagged.length === 0) {
    const allNoData = incoming.every((l) => l.label === 'not_enough_data');
    return allNoData
      ? 'Not enough data to name a contributor.'
      : 'No clear link to an earlier topic. Review this topic directly.';
  }

  const top = flagged[0];
  const x = labelOf(top.src);
  let sentence =
    top.label === 'likely_contributor'
      ? `${x} is a likely contributor. Review it first.`
      : `Students weak on ${x} were often weak here too.`;
  // review_first further upstream than the immediate contributor → point all the way back.
  if (focus.review_first && focus.review_first !== top.src)
    sentence += ` Start with ${labelOf(focus.review_first)}, the earliest linked topic in this branch.`;
  return sentence;
}
