import { post, del } from './client';

export interface Student {
  id: string;
  email: string;
  role: string;
  // Temp password, returned once to share — null when the account already existed
  // (its password is never overwritten; use reset-password to recover it).
  password: string | null;
  created?: boolean;
}

// professor/admin provisions a student (Cognito user + enrollment in the course).
// Omitting password lets the server mint a temp one, returned so it can be shared.
export function createStudent(email: string, courseId?: string, password?: string): Promise<Student> {
  return post<Student>('/api/auth/students', {
    email,
    course_id: courseId || null,
    password: password || null,
  });
}

export interface BatchStudentResult {
  email: string;
  status: 'created' | 'exists' | 'skipped' | 'failed';
  password?: string | null;
  error?: string;
}

export interface BatchResult {
  results: BatchStudentResult[];
  count: number;
  created: number;
  existing: number;
  skipped: number;
  failed: number;
}

// Provision many students in one request. Resilient per row; new students'
// temp passwords are returned once. Chunk large rosters at the call site.
export function createStudentsBatch(emails: string[], courseId?: string): Promise<BatchResult> {
  return post<BatchResult>('/api/auth/students/batch', {
    emails,
    course_id: courseId || null,
  });
}

// Drop a student from a course by email. The server removes both the public
// roster row and the authoritative auth-side enrollment, so the drop sticks.
export function dropCourseStudent(courseId: string, email: string): Promise<{ status: string; email: string }> {
  return del(`/api/courses/${courseId}/students?email=${encodeURIComponent(email)}`);
}

// Reset & reveal: mint a fresh temp password for an already-enrolled student and
// return it once (a lost temp can't be retrieved, only replaced).
export function resetStudentPassword(email: string): Promise<{ email: string; password: string }> {
  return post<{ email: string; password: string }>('/api/auth/students/reset-password', { email });
}

// Mint a credential-free join link for an enrolled student (S-E-1.1): one click,
// no password — the student lands straight in their first check.
export function createJoinLink(courseId: string, email: string): Promise<{ token: string; url: string; student_email: string; days: number }> {
  return post(`/api/courses/${courseId}/join-link`, { student_email: email });
}
