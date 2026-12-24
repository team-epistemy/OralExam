// Device-first exam recorder (Epistemy+). The microphone stream is sliced into short
// chunks; each chunk is written to local storage (IndexedDB) BEFORE any upload is
// attempted, so a dropped connection or a tab crash never loses audio. Uploads run in
// the background with retry; on reconnect, reconcile() re-sends exactly the gaps the
// server is missing (see resume.ts). The backend/storage calls are injected so this is
// decoupled from the HTTP client and the IndexedDB glue is swappable for tests.
import { chunksToReupload, type ResumeState } from './resume';

export interface ChunkStore {
  put(index: number, blob: Blob): Promise<void>;
  get(index: number): Promise<Blob | undefined>;
  indices(): Promise<number[]>;
  clear(): Promise<void>;
}

export interface Uploader {
  presignChunk(examId: string, index: number): Promise<{ upload_url: string; key: string }>;
  putChunk(url: string, blob: Blob): Promise<void>;
  ackChunk(examId: string, index: number): Promise<ResumeState>;
  declareEnd(examId: string, finalIndex: number): Promise<ResumeState>;
  resumeState(examId: string): Promise<ResumeState>;
}

export interface RecorderStatus {
  recording: boolean;
  recorded: number;      // chunks captured locally
  acked: number;         // chunks the server has confirmed
  safe: boolean;         // every recorded chunk is acked
}

const DEFAULT_TIMESLICE_MS = 5000;
const MAX_RETRIES = 6;

export class ExamRecorder {
  private mr: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private next = 0;                      // next chunk index to assign
  private acked = new Set<number>();
  private pending = new Map<number, Promise<void>>();
  private finalIndex: number | null = null;

  // Explicit fields (not constructor parameter properties) — the app build sets
  // erasableSyntaxOnly, which forbids parameter properties (they emit runtime code).
  private readonly examId: string;
  private readonly store: ChunkStore;
  private readonly uploader: Uploader;
  private readonly onStatus: (s: RecorderStatus) => void;
  private readonly timesliceMs: number;

  constructor(
    examId: string,
    store: ChunkStore,
    uploader: Uploader,
    onStatus: (s: RecorderStatus) => void = () => {},
    timesliceMs: number = DEFAULT_TIMESLICE_MS,
  ) {
    this.examId = examId;
    this.store = store;
    this.uploader = uploader;
    this.onStatus = onStatus;
    this.timesliceMs = timesliceMs;
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.mr = new MediaRecorder(this.stream, { mimeType: 'audio/webm' });
    this.mr.ondataavailable = (e) => { if (e.data && e.data.size) void this.onChunk(e.data); };
    this.mr.start(this.timesliceMs);     // emit a chunk every timeslice
    this.emit(true);
  }

  // Device-first: persist locally, THEN upload. Upload failure never loses the chunk.
  private async onChunk(blob: Blob): Promise<void> {
    const index = this.next++;
    await this.store.put(index, blob);   // durable on device first
    this.schedule(index);
    this.emit(this.mr?.state === 'recording');
  }

  private schedule(index: number): void {
    if (this.pending.has(index) || this.acked.has(index)) return;
    this.pending.set(index, this.uploadWithRetry(index).finally(() => this.pending.delete(index)));
  }

  private async uploadWithRetry(index: number): Promise<void> {
    const blob = await this.store.get(index);
    if (!blob) return;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const { upload_url } = await this.uploader.presignChunk(this.examId, index);
        await this.uploader.putChunk(upload_url, blob);
        const state = await this.uploader.ackChunk(this.examId, index);
        this.acked = new Set(state.received);
        this.emit(this.mr?.state === 'recording');
        return;
      } catch {
        await delay(Math.min(1000 * 2 ** attempt, 15000));   // capped backoff
      }
    }
    // Exhausted retries: the chunk stays in the store; reconcile() will retry later.
  }

  async stop(): Promise<ResumeState> {
    if (this.mr && this.mr.state !== 'inactive') {
      await new Promise<void>((res) => { this.mr!.onstop = () => res(); this.mr!.stop(); });
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.finalIndex = this.next - 1;
    await Promise.allSettled([...this.pending.values()]);     // drain in-flight uploads
    await this.reconcile();                                   // re-send any gaps
    const state = await this.uploader.declareEnd(this.examId, this.finalIndex);
    this.acked = new Set(state.received);
    this.emit(false);
    return state;
  }

  // On reconnect / after failures: re-send exactly the locally-held chunks the server
  // is missing. Safe to call repeatedly.
  async reconcile(): Promise<void> {
    const [state, local] = await Promise.all([
      this.uploader.resumeState(this.examId), this.store.indices(),
    ]);
    this.acked = new Set(state.received);
    for (const index of chunksToReupload(state.received, local)) {
      this.schedule(index);
    }
    await Promise.allSettled([...this.pending.values()]);
    this.emit(this.mr?.state === 'recording');
  }

  private emit(recording: boolean): void {
    const recorded = this.next;
    this.onStatus({
      recording,
      recorded,
      acked: this.acked.size,
      safe: !recording && this.finalIndex !== null && this.acked.size >= recorded,
    });
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

// IndexedDB-backed ChunkStore: one object store per exam, chunk blobs keyed by index.
export function indexedDbChunkStore(examId: string): ChunkStore {
  const DB = 'epistemy-plus-recordings';
  const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('chunks'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const key = (index: number) => `${examId}:${index}`;
  const tx = async (mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest) => {
    const db = await openDb();
    return new Promise<any>((resolve, reject) => {
      const req = fn(db.transaction('chunks', mode).objectStore('chunks'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  };
  return {
    put: (index, blob) => tx('readwrite', (s) => s.put(blob, key(index))).then(() => undefined),
    get: (index) => tx('readonly', (s) => s.get(key(index))),
    indices: () => tx('readonly', (s) => s.getAllKeys()).then((keys: IDBValidKey[]) =>
      keys.filter((k) => String(k).startsWith(`${examId}:`))
          .map((k) => Number(String(k).split(':')[1]))),
    clear: async () => {
      const keys: IDBValidKey[] = await tx('readonly', (s) => s.getAllKeys());
      await Promise.all(keys.filter((k) => String(k).startsWith(`${examId}:`))
        .map((k) => tx('readwrite', (s) => s.delete(k))));
    },
  };
}
