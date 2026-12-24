// Crash-recovery reconciliation for device-first exam recording (Epistemy+).
// Mirror of epistemy_plus.recording.plan_resume on the backend: on reconnect the
// device holds some chunks locally and the server has acked some; this decides which
// locally-held chunks still need (re-)uploading. Pure + unit-tested; the recorder
// drives the actual uploads.

export interface ResumeState {
  received: number[];
  final_index: number | null;
  missing: number[];
  complete: boolean;
}

// Locally-held chunks the server is missing, ascending — exactly what to re-send.
export function chunksToReupload(serverReceived: number[], deviceChunks: number[]): number[] {
  const have = new Set(serverReceived);
  return [...new Set(deviceChunks)].filter((i) => !have.has(i)).sort((a, b) => a - b);
}

// True once every chunk the device recorded has been acked by the server — the
// "this exam is safe, nothing lost" signal the UI shows between students.
export function allChunksSafe(serverReceived: number[], deviceChunks: number[]): boolean {
  return chunksToReupload(serverReceived, deviceChunks).length === 0;
}
