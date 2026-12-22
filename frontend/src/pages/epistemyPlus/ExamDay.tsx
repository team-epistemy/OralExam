import { useRef, useState } from 'react';
import { Mic, Square, Check, Loader2, ShieldCheck, ChevronRight, AlertTriangle } from 'lucide-react';
import { ExamRecorder, indexedDbChunkStore, type RecorderStatus } from '../../epistemyPlus/recorder';
import { httpUploader } from '../../epistemyPlus/api';

// Professor exam-day screen (Epistemy+ Sprint 1 + exam-day shell). Steps through a class
// list one student at a time: record consent → open the mic → record → confirm the audio
// is safely uploaded → Next. Device-first recording (see recorder.ts) means a dropped
// connection never loses audio. The timer, quick score, shadow-mode AI and review come
// in Sprint 2/3; this is the capture loop that proves "never loses an exam" end to end.

type Phase = 'setup' | 'ready' | 'recording' | 'stopping' | 'done';

function newExamId(): string {
  return (crypto as any).randomUUID ? crypto.randomUUID()
    : `exam-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function ExamDay() {
  const [students, setStudents] = useState<string[]>([]);
  const [roster, setRoster] = useState('');
  const [idx, setIdx] = useState(0);
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>('setup');
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<ExamRecorder | null>(null);
  const examIdRef = useRef<string>('');

  const current = students[idx];
  const safe = status?.safe === true;

  function startDay() {
    const names = roster.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!names.length) return;
    setStudents(names);
    setIdx(0);
    setPhase('ready');
  }

  async function startRecording() {
    setError(null);
    const examId = newExamId();
    examIdRef.current = examId;
    const rec = new ExamRecorder(examId, indexedDbChunkStore(examId), httpUploader, setStatus);
    recorderRef.current = rec;
    try {
      await rec.start();
      setPhase('recording');
    } catch {
      setError('Could not open the microphone. Check the browser permission and the device, then try again.');
      recorderRef.current = null;
    }
  }

  async function stopRecording() {
    setPhase('stopping');
    try {
      await recorderRef.current?.stop();
    } catch {
      setError('Recording stopped, but some audio is still uploading — it will finish in the background.');
    }
    setPhase('done');
  }

  function nextStudent() {
    recorderRef.current = null;
    examIdRef.current = '';
    setStatus(null);
    setConsent(false);
    setError(null);
    if (idx + 1 < students.length) {
      setIdx(idx + 1);
      setPhase('ready');
    } else {
      setPhase('setup');          // end of the class list
      setStudents([]);
      setRoster('');
      setIdx(0);
    }
  }

  // ── Setup: paste the class list ────────────────────────────────────────────
  if (phase === 'setup') {
    return (
      <div className="max-w-xl mx-auto space-y-4">
        <h1 className="text-xl font-semibold text-gray-900">Exam day</h1>
        <p className="text-sm text-gray-600">
          Paste the class list, one student per line. You'll step through them one at a time;
          the recording is saved on this device first, so a dropped connection never loses it.
        </p>
        <textarea
          value={roster}
          onChange={(e) => setRoster(e.target.value)}
          rows={8}
          placeholder={'Ada Lovelace\nAlan Turing\nGrace Hopper'}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={startDay}
          disabled={!roster.trim()}
          className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-40"
        >
          Start exam day <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  // ── Per-student loop ─────────────────────────────────────────────────────
  return (
    <div className="max-w-xl mx-auto space-y-5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold text-gray-900">{current}</h1>
        <span className="text-xs text-gray-500 tabular-nums">
          Student {idx + 1} of {students.length}
        </span>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
        </div>
      )}

      {/* Consent gate — the mic cannot open until consent is recorded. */}
      {phase === 'ready' && (
        <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
          <label className="flex items-start gap-3 text-sm text-gray-700">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)}
                   className="mt-0.5 h-4 w-4" />
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-navy" />
              {current} agreed to be recorded for this exam. A student who declines is examined on
              paper, with no effect on their grade.
            </span>
          </label>
          <button
            onClick={startRecording}
            disabled={!consent}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Mic className="w-4 h-4" /> Start recording
          </button>
        </div>
      )}

      {/* Recording */}
      {phase === 'recording' && (
        <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm text-red-600">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse" /> Recording…
            <span className="text-gray-400 tabular-nums ml-1">
              {status ? `${status.acked}/${status.recorded} chunks saved` : ''}
            </span>
          </div>
          <button
            onClick={stopRecording}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-black"
          >
            <Square className="w-4 h-4" /> Stop &amp; save
          </button>
        </div>
      )}

      {/* Stopping / done — wait for the "all audio safe" signal before Next. */}
      {(phase === 'stopping' || phase === 'done') && (
        <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
          {safe ? (
            <div className="flex items-center gap-2 text-sm text-green-700">
              <Check className="w-4 h-4" /> All audio uploaded and safe.
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <Loader2 className="w-4 h-4 animate-spin" /> Securing audio
              {status ? ` (${status.acked}/${status.recorded})` : ''}… you can start the next student; upload finishes in the background.
            </div>
          )}
          <button
            onClick={nextStudent}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
          >
            {idx + 1 < students.length ? 'Next student' : 'Finish exam day'} <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
