import { get } from './client';

// Gap note for a weak sub-topic (P-P-2.1): likely cause traced through weak
// prerequisites + recurring reasoning errors, with counts and transcript evidence.
export interface PrereqCause {
  label: string;
  mastery: number;
  depth: number;
}
export interface ErrorCluster {
  cause: string;
  count: number;
  students: number;
  evidence: string[];
}
export interface GapNote {
  concept: string;
  concept_id: string;
  mastery: number;
  target: number;
  below_target: boolean;
  headline: string;
  summary: string;
  prereq_causes: PrereqCause[];
  error_clusters: ErrorCluster[];
  evidence_count: number;
  clustering_unavailable: boolean;
}

export function getGapNote(courseId: string, conceptId: string): Promise<GapNote> {
  return get<GapNote>(`/api/courses/${courseId}/topics/${encodeURIComponent(conceptId)}/gap-note`);
}
