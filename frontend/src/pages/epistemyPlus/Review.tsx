import { useMemo, useState } from 'react';
import { Quote, Check, Lock, FileText, PenLine } from 'lucide-react';
import { groundedSuggestions, revealWhenGraded, type Suggestion } from '../../epistemyPlus/reviewGuards';

// Review & sign-off (Epistemy+ Sprint 3), professor-first and shadow-gated: the
// professor records a score and note FIRST; only then are suggestions revealed, and
// only those carrying a verbatim transcript quote (reviewGuards). Live transcripts +
// scorer suggestions arrive from the backend once transcription + rubric scoring land
// (Sprint 0 model). Until then this runs on a labelled sample so the flow is reviewable.

interface Segment { text: string; speaker: 'professor' | 'student' | string; }
interface CompletedExam { student: string; transcript: Segment[]; suggestions: Suggestion[]; }

const SAMPLE: CompletedExam = {
  student: 'Sample student',
  transcript: [
    { text: 'What is the mechanism of warfarin?', speaker: 'professor' },
    { text: 'Warfarin inhibits vitamin K epoxide reductase, lowering clotting factors.', speaker: 'student' },
    { text: 'And a key interaction to warn about?', speaker: 'professor' },
    { text: 'It interacts with many antibiotics, raising bleeding risk.', speaker: 'student' },
  ],
  suggestions: [
    { id: 'm1', quote: 'inhibits vitamin K epoxide reductase', text: 'Mechanism stated correctly — full marks on recall.' },
    { id: 'm2', quote: 'interacts with many antibiotics, raising bleeding risk', text: 'Names an interaction class and the risk.' },
    // Ungrounded: no such line in the transcript — must never be shown.
    { id: 'x1', quote: 'the student said warfarin is an antibiotic', text: 'Flag factual error.' },
  ],
};

export default function Review() {
  const exam = SAMPLE;
  const [score, setScore] = useState('');
  const [note, setNote] = useState('');
  const [graded, setGraded] = useState(false);
  const [signedOff, setSignedOff] = useState(false);

  const transcriptText = useMemo(() => exam.transcript.map((s) => s.text).join(' '), [exam]);
  const split = useMemo(() => groundedSuggestions(exam.suggestions, transcriptText), [exam, transcriptText]);
  // Shadow mode: null until the professor's grade is in.
  const revealed = revealWhenGraded(graded, split.shown);

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Review &amp; sign off</h1>
        <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
          Sample — live transcripts appear once recordings are transcribed
        </span>
      </div>

      {/* Transcript */}
      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <h2 className="text-sm font-medium text-slate-700 mb-3 inline-flex items-center gap-1.5">
          <FileText className="w-4 h-4 text-slate-400" /> Transcript — {exam.student}
        </h2>
        <div className="space-y-2">
          {exam.transcript.map((s, i) => (
            <p key={i} className="text-sm">
              <span className={`inline-block w-20 shrink-0 font-medium ${
                s.speaker === 'professor' ? 'text-slate-500' : 'text-teal-700'}`}>
                {s.speaker === 'professor' ? 'Professor' : 'Student'}
              </span>
              <span className="text-slate-800">{s.text}</span>
            </p>
          ))}
        </div>
      </div>

      {/* Professor grade first */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <h2 className="text-sm font-medium text-slate-700 inline-flex items-center gap-1.5">
          <PenLine className="w-4 h-4 text-slate-400" /> Your grade
        </h2>
        <div className="grid sm:grid-cols-[120px_1fr] gap-3">
          <div>
            <label className="block text-xs text-slate-500 mb-1">Score (0–100)</label>
            <input type="number" min={0} max={100} value={score} disabled={graded}
              onChange={(e) => setScore(e.target.value)}
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50" />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Note (shown to the student)</label>
            <textarea rows={2} value={note} disabled={graded}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50" />
          </div>
        </div>
        {!graded && (
          <button onClick={() => setGraded(true)} disabled={score === ''}
            className="inline-flex items-center gap-2 px-4 py-2 bg-teal-600 text-white rounded-lg text-sm font-medium hover:bg-teal-700 disabled:opacity-40">
            Submit grade
          </button>
        )}
      </div>

      {/* Suggestions — hidden until graded (shadow mode), then only quote-backed ones */}
      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <h2 className="text-sm font-medium text-slate-700 mb-3">Suggestions</h2>
        {revealed === null ? (
          <p className="inline-flex items-center gap-2 text-sm text-slate-500">
            <Lock className="w-4 h-4" /> Suggestions appear after you submit your grade.
          </p>
        ) : (
          <div className="space-y-3">
            {revealed.map((s) => (
              <div key={String(s.id)} className="border-l-2 border-teal-400 pl-3">
                <p className="text-sm text-slate-800">{s.text}</p>
                <p className="mt-1 text-xs text-slate-500 inline-flex items-start gap-1.5">
                  <Quote className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-400" />
                  <span className="italic">“{s.quote}”</span>
                </p>
              </div>
            ))}
            {split.suppressed.length > 0 && (
              <p className="text-xs text-slate-400">
                {split.suppressed.length} suggestion{split.suppressed.length === 1 ? '' : 's'} suppressed — no matching transcript quote.
              </p>
            )}
            {!signedOff ? (
              <button onClick={() => setSignedOff(true)}
                className="mt-2 inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-black">
                <Check className="w-4 h-4" /> Sign off this grade
              </button>
            ) : (
              <p className="mt-2 inline-flex items-center gap-2 text-sm text-green-700">
                <Check className="w-4 h-4" /> Signed off — score {score} recorded.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
