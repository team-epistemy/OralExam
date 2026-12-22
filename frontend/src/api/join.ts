import { get } from './client';

// Credential-free student join (S-E-1.1). The public /api/join/<token> endpoint
// resolves the link to the student's course + active checks and mints a real
// app session token the SPA stores as its bearer — the student becomes a normal
// authenticated student user with no sign-in.
export interface JoinCheck {
  assignment_id: string;
  title: string;
}
export interface JoinResolve {
  status: 'ok' | 'expired' | 'not_found' | 'error';
  message?: string;
  session_token?: string;
  org_name?: string;
  course_id?: string;
  course_name?: string;
  student_email?: string;
  role?: string;
  checks?: JoinCheck[];
}

export function resolveJoin(token: string): Promise<JoinResolve> {
  return get<JoinResolve>(`/api/join/${encodeURIComponent(token)}`);
}
