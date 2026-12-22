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
