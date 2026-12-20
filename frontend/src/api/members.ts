import { get, post, del } from './client';

// Course staff (multi-instructor courses). Both roles currently have the same
// full access to the course; GSI-specific permissions come later.
export type MemberRole = 'instructor' | 'gsi';

export interface CourseMember {
  app_user_id: string;
  email: string;
  role: MemberRole;
  created_at: string | null;
}

export interface AddedMember {
  app_user_id: string;
  email: string;
  role: string;
}

export async function listMembers(courseId: string): Promise<CourseMember[]> {
  const r = await get<{ members: CourseMember[] }>(`/api/courses/${courseId}/members`);
  return r.members || [];
}

export async function addMember(courseId: string, email: string, role: MemberRole): Promise<AddedMember> {
  return post<AddedMember>(`/api/courses/${courseId}/members`, { email: email.trim(), role });
}

export async function removeMember(courseId: string, appUserId: string): Promise<{ removed: string }> {
  return del<{ removed: string }>(`/api/courses/${courseId}/members/${encodeURIComponent(appUserId)}`);
}
