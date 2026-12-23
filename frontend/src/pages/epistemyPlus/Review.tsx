import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Quote, Check, Lock, FileText, PenLine, ChevronRight } from 'lucide-react';
import { groundedSuggestions, revealWhenGraded } from '../../epistemyPlus/reviewGuards';
import { listExams, getExam, saveExam, type CompletedExam } from '../../epistemyPlus/examStore';

// Review & sign-off — professor-first and shadow-gated. Reads a real, live-transcribed
// exam from the store (?exam=<id>, produced by the demo or exam-day flow); with none it
// falls back to a labelled sample. Score + note FIRST, then only quote-backed suggestions
// are revealed, then sign off (persisted back to the store).

const SAMPLE: CompletedExam = {
  id: 'sample', student: 'Sample student', createdAt: 0, source: 'demo',
  transcript: [
    { text: 'What is the mechanism of warfarin?', speaker: 'professor' },
    { text: 'Warfarin inhibits vitamin K epoxide reductase, lowering clotting factors.', speaker: 'student' },
    { text: 'And a key interaction to warn about?', speaker: 'professor' },
    { text: 'It interacts with many antibiotics, raising bleeding risk.', speaker: 'student' },
  ],
  suggestions: [
    { id: 'm1', quote: 'inhibits vitamin K epoxide reductase', text: 'Mechanism stated correctly.' },
    { id: 'm2', quote: 'interacts with many antibiotics, raising bleeding risk', text: 'Names an interaction class and the risk.' },
    { id: 'x1', quote: 'the student said warfarin is an antibiotic', text: 'Ungrounded — must never be shown.' },
  ],
};

export default function Review() {
  const [params] = useSearchParams();
  const examId = params.get('exam');
  const stored = listExams();

  const exam: CompletedExam | null = examId
    ? (examId === 'sample' ? SAMPLE : getExam(examId) ?? SAMPLE)
    : (stored.length ? null : SAMPLE);

  // Picker: no ?exam and there are stored exams.
  if (!exam) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Review &amp; sign off</h1>
        <p className="text-sm text-slate-600">Pick an exam to review.</p>
        <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
          {stored.map((e) => (
            <Link key={e.id} to={`/plus/review?exam=${e.id}`}
              className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
              <FileText className="w-4 h-4 text-slate-400" />
              <span className="flex-1 text-sm text-slate-900">{e.student}</span>
              <span className="text-xs text-slate-400">{e.source} · {e.transcript.length} lines{e.signedOff ? ' · signed off' : ''}</span>
              <ChevronRight className="w-4 h-4 text-slate-300" />
            </Link>
          ))}
          <Link to="/plus/review?exam=sample" className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50 text-sm text-slate-500">
            <FileText className="w-4 h-4 text-slate-300" /> View sample exam
          </Link>
        </div>
      </div>
    );
  }

  return <ReviewOne key={exam.id} exam={exam} />;
}

function ReviewOne({ exam }: { exam: CompletedExam }) {
  const [score, setScore] = useState(exam.score != null ? String(exam.score) : '');
  const [note, setNote] = useState(exam.note ?? '');
  const [graded, setGraded] = useState(exam.score != null);
  const [signedOff, setSignedOff] = useState(exam.signedOff === true);
  const isSample = exam.id === 'sample';

  const transcriptText = useMemo(() => exam.transcript.map((s) => s.text).join(' '), [exam]);
  const split = useMemo(() => groundedSuggestions(exam.suggestions, transcriptText), [exam, transcriptText]);
  const revealed = revealWhenGraded(graded, split.shown);

  function signOff() {
    setSignedOff(true);
    if (!isSample) {
      saveExam({ ...exam, score: score === '' ? null : Number(score), note, signedOff: true });
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Review &amp; sign off</h1>
        <span className={`text-xs rounded px-2 py-0.5 border ${
          isSample ? 'text-amber-700 bg-amber-50 border-amber-200' : 'text-teal-700 bg-teal-50 border-teal-200'}`}>
          {isSample ? 'Sample exam' : `Live transcript · ${exam.source}`}
        </span>
      </div>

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

      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <h2 className="text-sm font-medium text-slate-700 mb-3">Suggestions</h2>
        {revealed === null ? (
          <p className="inline-flex items-center gap-2 text-sm text-slate-500">
            <Lock className="w-4 h-4" /> Suggestions appear after you submit your grade.
          </p>
        ) : (
          <div className="space-y-3">
            {revealed.length === 0 && <p className="text-sm text-slate-500">No quote-backed suggestions for this exam.</p>}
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
              <button onClick={signOff}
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
