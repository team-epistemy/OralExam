import { get, post } from './client';

// Topics an instructor flags to revisit (P-P-4.1). Surfaced on the instructor
// view now; the GSI section view picks these up once that role exists.
export interface TopicFlag {
  flag_id: string;
  concept_id: string;
  label: string | null;
  note: string | null;
  flagged_by: string | null;
  created_at: string | null;
}

export interface FlagCreate {
  concept_id: string;
  label?: string;
  note?: string;
  assignment_id?: string;
}

export function listFlags(courseId: string): Promise<{ flags: TopicFlag[] }> {
  return get<{ flags: TopicFlag[] }>(`/api/courses/${courseId}/flags`);
}

export function createFlag(courseId: string, body: FlagCreate): Promise<{ status: string; flag_id?: string }> {
  return post<{ status: string; flag_id?: string }>(`/api/courses/${courseId}/flags`, body);
}
