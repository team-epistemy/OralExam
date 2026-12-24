import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Mic, Square, Check, Loader2, ShieldCheck, ChevronRight, AlertTriangle, Clock } from 'lucide-react';
import { ExamRecorder, indexedDbChunkStore, type RecorderStatus } from '../../epistemyPlus/recorder';
import { httpUploader } from '../../epistemyPlus/api';
import { LiveTranscriber } from '../../epistemyPlus/liveTranscribe';
import { placeholderSuggestions } from '../../epistemyPlus/demoScoring';
import { saveExam, type ExamSegment } from '../../epistemyPlus/examStore';

// Professor exam-day screen with the live flow (Sprint 2): consent → record (device-first
// audio + a live speaker-tagged transcript + an elapsed timer) → quick score + note →
// next, one tap between students. Each finished exam is saved for Review. Shadow mode:
// the professor's score is their own; no AI is shown here (suggestions live in Review,
// hidden until the grade is in).

type Phase = 'setup' | 'ready' | 'recording' | 'done';

function newExamId(): string {
  return (crypto as { randomUUID?: () => string }).randomUUID?.() ?? `exam-${Date.now()}`;
}
function mmss(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

export default function ExamDay() {
  const [students, setStudents] = useState<string[]>([]);
  const [roster, setRoster] = useState('');
  const [idx, setIdx] = useState(0);
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>('setup');
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [speaker, setSpeaker] = useState<'professor' | 'student'>('professor');
  const [segments, setSegments] = useState<ExamSegment[]>([]);
  const [interim, setInterim] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [score, setScore] = useState('');
  const [note, setNote] = useState('');

  const recorderRef = useRef<ExamRecorder | null>(null);
  const transcriberRef = useRef<LiveTranscriber | null>(null);
  const examIdRef = useRef('');
  const startedAtRef = useRef(0);

  const current = students[idx];
  const safe = status?.safe === true;

  // Elapsed timer while recording.
  useEffect(() => {
    if (phase !== 'recording') return;
    const h = setInterval(() => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)), 500);
    return () => clearInterval(h);
  }, [phase]);

  function startDay() {
    const names = roster.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!names.length) return;
    setStudents(names); setIdx(0); setPhase('ready');
  }

  async function startRecording() {
    setError(null);
    const examId = newExamId();
    examIdRef.current = examId;
    setSegments([]); setInterim(''); setScore(''); setNote('');
    const rec = new ExamRecorder(examId, indexedDbChunkStore(examId), httpUploader, setStatus);
    recorderRef.current = rec;
    try {
      await rec.start();                                   // device-first audio (durable)
      const lt = new LiveTranscriber();
      lt.setSpeaker(speaker);
      lt.start((seg) => { setSegments((p) => [...p, seg]); setInterim(''); }, (txt) => setInterim(txt));
      transcriberRef.current = lt;
      startedAtRef.current = Date.now();
      setElapsed(0);
      setPhase('recording');
    } catch {
      setError('Could not open the microphone. Check the browser permission and try again.');
      recorderRef.current = null;
    }
  }

  function pickSpeaker(s: 'professor' | 'student') {
    setSpeaker(s);
    transcriberRef.current?.setSpeaker(s);
  }

  async function stopRecording() {
    transcriberRef.current?.stop();
    transcriberRef.current = null;
    try { await recorderRef.current?.stop(); } catch { /* upload finishes in the background */ }
    setPhase('done');
  }

  function nextStudent() {
    // Save the finished exam for Review (transcript + the professor's score/note).
    saveExam({
      id: examIdRef.current || newExamId(),
      student: current, createdAt: Date.now(), source: 'exam-day',
      transcript: segments, suggestions: placeholderSuggestions(segments),
      score: score === '' ? null : Number(score), note,
    });
    recorderRef.current = null; examIdRef.current = '';
    setStatus(null); setConsent(false); setSegments([]); setInterim('');
    setScore(''); setNote(''); setError(null); setSpeaker('professor');
    if (idx + 1 < students.length) { setIdx(idx + 1); setPhase('ready'); }
    else { setStudents([]); setRoster(''); setIdx(0); setPhase('setup'); }
  }

  if (phase === 'setup') {
    return (
      <div className="max-w-xl mx-auto space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Exam day</h1>
        <p className="text-sm text-slate-600">
          Paste the class list, one student per line. Each recording is saved on this device
          first, so a dropped connection never loses it.
        </p>
        <textarea value={roster} onChange={(e) => setRoster(e.target.value)} rows={8}
          placeholder={'Ada Lovelace\nAlan Turing\nGrace Hopper'}
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-500" />
        <button onClick={startDay} disabled={!roster.trim()}
          className="inline-flex items-center gap-2 px-4 py-2 bg-teal-600 text-white rounded-lg text-sm font-medium hover:bg-teal-700 disabled:opacity-40">
          Start exam day <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold text-slate-900">{current}</h1>
        <span className="text-xs text-slate-500 tabular-nums">Student {idx + 1} of {students.length}</span>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
        </div>
      )}

      {phase === 'ready' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <label className="flex items-start gap-3 text-sm text-slate-700">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4" />
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-teal-600" />
              {current} agreed to be recorded. A student who declines is examined on paper, with no effect on their grade.
            </span>
          </label>
          <button onClick={startRecording} disabled={!consent}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed">
            <Mic className="w-4 h-4" /> Start recording
          </button>
        </div>
      )}

      {phase === 'recording' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-2 text-sm text-red-600">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse" /> Recording
            </span>
            <span className="inline-flex items-center gap-1 text-sm text-slate-500 tabular-nums">
              <Clock className="w-3.5 h-3.5" /> {mmss(elapsed)}
            </span>
            <span className="text-xs text-slate-400 tabular-nums">
              {status ? `${status.acked}/${status.recorded} chunks saved` : ''}
            </span>
            <div className="flex-1" />
            {(['professor', 'student'] as const).map((s) => (
              <button key={s} onClick={() => pickSpeaker(s)}
                className={`px-2.5 py-1 rounded-full text-xs font-medium border ${
                  speaker === s ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-slate-600 border-slate-300'}`}>
                {s === 'professor' ? 'Professor' : 'Student'}
              </button>
            ))}
          </div>
          <div className="min-h-[6rem] border border-slate-100 rounded-lg p-3 bg-slate-50/50 space-y-1.5">
            {segments.length === 0 && !interim && <p className="text-sm text-slate-400">Live transcript…</p>}
            {segments.map((s, i) => (
              <p key={i} className="text-sm">
                <span className={`inline-block w-20 shrink-0 font-medium ${s.speaker === 'professor' ? 'text-slate-500' : 'text-teal-700'}`}>
                  {s.speaker === 'professor' ? 'Professor' : 'Student'}
                </span>
                <span className="text-slate-800">{s.text}</span>
              </p>
            ))}
            {interim && <p className="text-sm text-slate-400 italic pl-20">{interim}</p>}
          </div>
          <button onClick={stopRecording}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-black">
            <Square className="w-4 h-4" /> Stop &amp; save
          </button>
        </div>
      )}

      {phase === 'done' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          {safe ? (
            <div className="flex items-center gap-2 text-sm text-green-700"><Check className="w-4 h-4" /> All audio uploaded and safe.</div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <Loader2 className="w-4 h-4 animate-spin" /> Securing audio{status ? ` (${status.acked}/${status.recorded})` : ''}… upload finishes in the background.
            </div>
          )}
          <div className="grid sm:grid-cols-[120px_1fr] gap-3">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Quick score (0–100)</label>
              <input type="number" min={0} max={100} value={score} onChange={(e) => setScore(e.target.value)}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Note</label>
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={nextStudent}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-teal-600 text-white rounded-lg text-sm font-medium hover:bg-teal-700">
              {idx + 1 < students.length ? 'Next student' : 'Finish exam day'} <ChevronRight className="w-4 h-4" />
            </button>
            <Link to="/plus/review" className="text-sm text-slate-500 hover:text-teal-700">Review saved exams →</Link>
          </div>
        </div>
      )}
    </div>
  );
}
