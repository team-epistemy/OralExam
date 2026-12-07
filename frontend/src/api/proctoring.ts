import { get, post } from './client';

// Exam camera snapshots (identity / proctor / response). Authed exams only —
// demo links never record. The browser PUTs each JPEG straight to the bucket via
// a short-lived signed URL; the row is recorded server-side at presign time.

export type ProctorKind = 'identity' | 'proctor' | 'response' | 'response_audio';

export interface ProctorMedia {
  media_id: string;
  kind: ProctorKind;
  turn_index: number | null;
  captured_at: string | null;
  url: string;
}

export async function uploadSnapshot(
  sessionId: string,
  kind: 'identity' | 'proctor' | 'response',
  blob: Blob,
  turnIndex?: number,
): Promise<void> {
  const { url } = await post<{ url: string }>('/api/proctoring/presign', {
    session_id: sessionId, kind, turn_index: turnIndex ?? null,
  });
  await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
}

// Per-answer spoken recording — reuses the proctoring presign/session_media
// plumbing with kind 'response_audio' (audio/webm). Fire-and-forget on submit.
export async function uploadAnswerAudio(
  sessionId: string,
  blob: Blob,
  turnIndex: number,
): Promise<void> {
  const { url } = await post<{ url: string }>('/api/proctoring/presign', {
    session_id: sessionId, kind: 'response_audio', turn_index: turnIndex,
  });
  await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'audio/webm' }, body: blob });
}

// Professor/admin review: the session's snapshots with signed view URLs.
export async function listProctoring(sessionId: string): Promise<ProctorMedia[]> {
  const r = await get<{ media: ProctorMedia[] }>(`/api/exams/${sessionId}/proctoring`);
  return r.media || [];
}
