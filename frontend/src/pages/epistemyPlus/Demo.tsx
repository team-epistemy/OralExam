import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Mic, Square, AlertTriangle, ClipboardCheck } from 'lucide-react';
import { LiveTranscriber, speechSupported } from '../../epistemyPlus/liveTranscribe';
import { placeholderSuggestions } from '../../epistemyPlus/demoScoring';
import { saveExam, type ExamSegment } from '../../epistemyPlus/examStore';

// Live demo: run the real capture → transcribe → review loop from the index page using
// the browser's speech recognition (no backend, no model decision). Flip the speaker
// before each line (one-mic auto-split needs the Sprint-0 model), speak, then hand the
// real transcript to Review. Explicitly a demo engine; production uses the medical model.

function demoId(): string {
  return (crypto as { randomUUID?: () => string }).randomUUID?.() ?? `demo-${Date.now()}`;
}

export default function Demo() {
  const navigate = useNavigate();
  const [listening, setListening] = useState(false);
  const [speaker, setSpeaker] = useState<'professor' | 'student'>('professor');
  const [segments, setSegments] = useState<ExamSegment[]>([]);
  const [interim, setInterim] = useState('');
  const t = useRef<LiveTranscriber | null>(null);
  const supported = speechSupported();

  function start() {
    const lt = new LiveTranscriber();
    lt.setSpeaker(speaker);
    lt.start(
      (seg) => { setSegments((prev) => [...prev, seg]); setInterim(''); },
      (text) => setInterim(text),
    );
    t.current = lt;
    setListening(true);
  }

  function stop() {
    t.current?.stop();
    t.current = null;
    setListening(false);
    setInterim('');
  }

  function pick(s: 'professor' | 'student') {
    setSpeaker(s);
    t.current?.setSpeaker(s);
  }

  function review() {
    stop();
    const id = demoId();
    saveExam({
      id, student: 'Live demo', createdAt: Date.now(), source: 'demo',
      transcript: segments, suggestions: placeholderSuggestions(segments),
    });
    navigate(`/plus/review?exam=${id}`);
  }

  if (!supported) {
    return (
      <div className="max-w-xl mx-auto bg-white rounded-xl border border-slate-200 p-6 text-center">
        <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto mb-3" />
        <h1 className="text-lg font-semibold text-slate-900 mb-1">Live demo needs Chrome or Edge</h1>
        <p className="text-sm text-slate-600">
          This demo uses the browser's built-in speech recognition, which Safari/Firefox don't
          expose. Open the link in Chrome or Edge to run it.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Live demo</h1>
        <p className="text-sm text-slate-600 mt-1">
          A real capture → transcribe → review loop, right here. Pick who's speaking, talk, and
          watch the transcript build; then review it. Browser speech — a stand-in for the
          medical model chosen in Sprint 0.
        </p>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500">Speaking now:</span>
          {(['professor', 'student'] as const).map((s) => (
            <button key={s} onClick={() => pick(s)}
              className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                speaker === s ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`}>
              {s === 'professor' ? 'Professor' : 'Student'}
            </button>
          ))}
          <div className="flex-1" />
          {!listening ? (
            <button onClick={start}
              className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700">
              <Mic className="w-4 h-4" /> Start
            </button>
          ) : (
            <button onClick={stop}
              className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-black">
              <Square className="w-4 h-4" /> Stop
            </button>
          )}
        </div>

        <div className="min-h-[8rem] border border-slate-100 rounded-lg p-3 bg-slate-50/50 space-y-1.5">
          {segments.length === 0 && !interim && (
            <p className="text-sm text-slate-400">Transcript will appear here as you speak…</p>
          )}
          {segments.map((s, i) => (
            <p key={i} className="text-sm">
              <span className={`inline-block w-20 shrink-0 font-medium ${
                s.speaker === 'professor' ? 'text-slate-500' : 'text-teal-700'}`}>
                {s.speaker === 'professor' ? 'Professor' : 'Student'}
              </span>
              <span className="text-slate-800">{s.text}</span>
            </p>
          ))}
          {interim && <p className="text-sm text-slate-400 italic pl-20">{interim}</p>}
        </div>
      </div>

      <button onClick={review} disabled={segments.length === 0}
        className="inline-flex items-center gap-2 px-5 py-2.5 bg-teal-600 text-white rounded-lg text-sm font-medium hover:bg-teal-700 disabled:opacity-40">
        <ClipboardCheck className="w-4 h-4" /> Review this exam
      </button>
    </div>
  );
}
