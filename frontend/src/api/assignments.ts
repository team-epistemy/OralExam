import { get, post } from './client';

// Deadline window / time limit / attempts (P-S-4.1). Omitted fields are left
// unchanged; deadline_at = null/"" clears the deadline.
export interface AssignmentSettings {
  deadline_at?: string | null;
  time_limit_minutes?: number | null;
  max_attempts?: number | null;
  max_turns?: number | null;
  // P-Q hint-ladder tuning (quantitative questions): EDS cost per graded hint (0..0.5
  // fraction) and how many hints the examiner offers. null = the global defaults.
  hint_penalty?: number | null;
  max_hint_rungs?: number | null;
  // P-Q execution weight (quantitative): fraction (0..0.10) the final numeric answer is
  // worth. 0/null = off (scored on reasoning only).
  execution_weight?: number | null;
}
export function updateAssignmentSettings(assignmentId: string, body: AssignmentSettings) {
  return post<{ status: string } & AssignmentSettings>(`/api/assignments/${assignmentId}/settings`, body);
}

export interface Assignment {
  id: string;
  course_id: string;
  title: string;
  question_ids: string[];
  available_from: string;
  available_until: string;
  adaptive: boolean;
  status: 'draft' | 'active' | 'closed';
  created_at: string;
}

export interface AssignmentSession {
  id: string;
  assignment_id: string;
  student_id: string;
  student_name: string;
  status: 'in_progress' | 'completed' | 'abandoned';
  score?: number;
  started_at: string;
  completed_at?: string;
}

export interface CreateAssignmentPayload {
  course_id: string;
  title: string;
  question_ids: string[];
  available_from: string;
  available_until: string;
  adaptive: boolean;
}

export async function createAssignment(payload: CreateAssignmentPayload): Promise<Assignment> {
  return post(`/api/courses/${payload.course_id}/assignments`, payload);
}

export async function listAssignments(courseId: string): Promise<Assignment[]> {
  return get(`/api/courses/${courseId}/assignments`);
}

export async function getAssignment(assignmentId: string): Promise<Assignment> {
  return get(`/api/assignments/${assignmentId}`);
}

export async function listStudentAssignments(): Promise<Assignment[]> {
  return get('/api/student/assignments');
}

export async function monitorAssignment(assignmentId: string): Promise<AssignmentSession[]> {
  return get(`/api/assignments/${assignmentId}/sessions`);
}
