// Real Uploader for the device recorder: talks to the mounted /api/plus endpoints for
// presign/ack/finalize/resume (via the platform api client, which carries the bearer
// token), and PUTs each chunk straight to storage with the presigned URL (no auth
// header — the signature is the authorization). Keeps the recorder decoupled from HTTP.
import { get, post } from '../api/client';
import { API_BASE_URL } from '../config';
import type { Uploader } from './recorder';
import type { ResumeState } from './resume';

const base = (examId: string) => `/api/plus/exams/${encodeURIComponent(examId)}`;

export const httpUploader: Uploader = {
  presignChunk(examId, index) {
    return post<{ upload_url: string; key: string; index: number }>(
      `${base(examId)}/chunks/${index}/upload-url`);
  },

  async putChunk(url, blob) {
    // Presigned URLs are absolute (storage host) but tolerate a relative one in dev.
    const target = /^https?:\/\//.test(url) ? url : `${API_BASE_URL}${url}`;
    const res = await fetch(target, {
      method: 'PUT',
      headers: { 'Content-Type': 'audio/webm' },
      body: blob,
    });
    if (!res.ok) throw new Error(`chunk upload failed: ${res.status}`);
  },

  ackChunk(examId, index) {
    return post<ResumeState>(`${base(examId)}/chunks/${index}/ack`);
  },

  declareEnd(examId, finalIndex) {
    return post<ResumeState>(`${base(examId)}/finalize`, { final_index: finalIndex });
  },

  resumeState(examId) {
    return get<ResumeState>(`${base(examId)}/resume`);
  },
};
