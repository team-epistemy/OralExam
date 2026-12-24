import { get } from './client';

// Preview of the deadline digest instructors receive when a check closes (P-P-4.2).
// The scheduled send (SES) lands with the deploy-PR infra; this is the exact content.
export interface DeadlineDigest {
  subject: string;
  body: string;
  completion_rate: number;
  class_average: number | null;
  weakest: string | null;
  title: string;
  completed: number;
  enrolled: number;
}

export function getDeadlineDigest(courseId: string, assignmentId: string): Promise<DeadlineDigest> {
  return get<DeadlineDigest>(`/api/courses/${courseId}/assignments/${assignmentId}/deadline-digest`);
}
