import { useEffect, useMemo, useState } from 'react';
import {
  Play, RotateCcw, Check, X, ChevronDown, ChevronRight, Quote,
  HelpCircle, User, PenLine, BadgeCheck, FastForward,
} from 'lucide-react';
import { scoreCohort, band, type ScoredExam, type ScoredQuestion } from '../../epistemyPlus/autoScore';
import { SAMPLE_EXAMS } from '../../epistemyPlus/sampleExam';

// Full auto demo with a detailed per-question animation. For each sample student it plays
// out: examiner asks → pause → student answers → examiner notes → scores, across all four
// questions, then a per-student sign-off — then moves to the next student and finally the
// class score view. Deterministic rubric scorer (autoScore) stands in for the Sprint-3 model.

type Phase = 'ask' | 'think' | 'answer' | 'note' | 'score' | 'signoff';
const ORDER: Phase[] = ['ask', 'think', 'answer', 'note', 'score', 'signoff'];
// ask/answer are long enough for the word-by-word stream (~75ms/word) to finish.
const DURATION: Record<Phase, number> = {
  ask: 1100, think: 550, answer: 1800, note: 750, score: 900, signoff: 1500,
};
const BAND_STYLE: Record<string, string> = {
  strong: 'bg-green-100 text-green-700',
  developing: 'bg-amber-100 text-amber-700',
  'needs work': 'bg-red-100 text-red-700',
};

export default function DemoAuto() {
  const { results, average } = useMemo(() => scoreCohort(SAMPLE_EXAMS), []);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [si, setSi] = useState(0);
  const [qi, setQi] = useState(0);
  const [phase, setPhase] = useState<Phase>('ask');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!running || done) return;
    const nQ = results[si].questions.length;
    const h = setTimeout(() => {
      if (phase === 'score') {
        if (qi + 1 < nQ) { setQi(qi + 1); setPhase('ask'); }
        else setPhase('signoff');
      } else if (phase === 'signoff') {
        if (si + 1 < results.length) { setSi(si + 1); setQi(0); setPhase('ask'); }
        else { setDone(true); setRunning(false); }
      } else {
        setPhase(ORDER[ORDER.indexOf(phase) + 1]);
      }
    }, DURATION[phase]);
    return () => clearTimeout(h);
  }, [running, done, si, qi, phase, results]);

  function run() { setSi(0); setQi(0); setPhase('ask'); setOpen(null); setDone(false); setRunning(true); }
  function skip() { setRunning(false); setDone(true); }

  if (!running && !done) {
    return (
      <div className="max-w-2xl mx-auto space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Auto demo — full exam day</h1>
        <p className="text-sm text-slate-600">
          Watch {results.length} sample students sit the oral exam: for each, the examiner asks,
          the student answers, the examiner notes and scores — four questions — then signs off.
          No microphone. The rubric scorer is a deterministic stand-in for the Sprint-3 model.
        </p>
        <button onClick={run}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-teal-600 text-white rounded-lg text-sm font-medium hover:bg-teal-700">
          <Play className="w-4 h-4" /> Run auto demo
        </button>
      </div>
    );
  }

  if (done) {
    return (
      <div className="max-w-2xl mx-auto space-y-5">
        <div className="flex items-baseline justify-between">
          <h1 className="text-xl font-semibold text-slate-900">Class results</h1>
          <button onClick={run} className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-teal-700">
            <RotateCcw className="w-3.5 h-3.5" /> Replay
          </button>
        </div>
        <div className="flex items-center gap-6 bg-white rounded-xl border border-slate-200 p-5">
          <div>
            <p className="text-3xl font-bold text-teal-600 tabular-nums">{average}%</p>
            <p className="text-xs text-slate-500">class average</p>
          </div>
          <div className="text-sm text-slate-600">
            {results.length} students · {results.filter((r) => band(r.percent) === 'strong').length} strong ·{' '}
            {results.filter((r) => band(r.percent) === 'needs work').length} need work
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
          {results.map((r) => (
            <ResultRow key={r.id} exam={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />
          ))}
        </div>
      </div>
    );
  }

  // ── Running: the animated per-student exam ─────────────────────────────────
  const exam = results[si];
  const nQ = exam.questions.length;
  const scoredSoFar = exam.questions.reduce((n, q, k) =>
    n + ((k < qi || (k === qi && (phase === 'score' || phase === 'signoff'))) ? q.score : 0), 0);

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">{exam.student}</h1>
          <p className="text-xs text-slate-500 tabular-nums">
            Student {si + 1} of {results.length}{phase === 'signoff' ? ' · signing off' : ` · question ${qi + 1} of ${nQ}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm tabular-nums text-slate-600">score {scoredSoFar}/{exam.max}</span>
          <button onClick={skip} className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-teal-700">
            <FastForward className="w-3.5 h-3.5" /> Skip to results
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {exam.questions.map((q, k) => {
          if (k > qi) return null;
          const cur = k === qi;
          return <QuestionBlock key={k} q={q} phase={cur ? phase : 'score'} active={cur && phase !== 'signoff'} />;
        })}
      </div>

      {phase === 'signoff' && <SignOff exam={exam} />}
    </div>
  );
}

// Reveals text one word at a time while `stream` is true (with a trailing cursor);
// shows the whole string instantly otherwise (completed questions, or once the phase
// advances past asking/answering).
function StreamingText({ text, stream }: { text: string; stream: boolean }) {
  const words = useMemo(() => text.split(/\s+/).filter(Boolean), [text]);
  const [n, setN] = useState(stream ? 0 : words.length);
  useEffect(() => {
    if (!stream) { setN(words.length); return; }
    setN(0);
    let i = 0;
    const h = setInterval(() => {
      i += 1;
      setN(i);
      if (i >= words.length) clearInterval(h);
    }, 75);
    return () => clearInterval(h);
  }, [text, stream, words.length]);
  const shownAll = n >= words.length;
  return <>{words.slice(0, n).join(' ')}{stream && !shownAll ? ' ▋' : ''}</>;
}

function Bubble({ who, children, muted }: { who: 'examiner' | 'student'; children: React.ReactNode; muted?: boolean }) {
  const examiner = who === 'examiner';
  return (
    <div className="flex items-start gap-2">
      <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${examiner ? 'bg-slate-200' : 'bg-teal-100'}`}>
        {examiner ? <HelpCircle className="w-3.5 h-3.5 text-slate-600" /> : <User className="w-3.5 h-3.5 text-teal-700" />}
      </div>
      <p className={`text-sm ${muted ? 'text-slate-400 italic' : examiner ? 'text-slate-700 font-medium' : 'text-slate-800'}`}>{children}</p>
    </div>
  );
}

function QuestionBlock({ q, phase, active }: { q: ScoredQuestion; phase: Phase; active: boolean }) {
  const shownAnswer = ['answer', 'note', 'score', 'signoff'].includes(phase);
  const noting = phase === 'note';
  const scored = phase === 'score' || phase === 'signoff';
  return (
    <div className={`border rounded-xl p-4 space-y-2 transition-colors ${active ? 'border-teal-300 bg-teal-50/30' : 'border-slate-200 bg-white'}`}>
      <Bubble who="examiner"><StreamingText text={q.question} stream={phase === 'ask'} /></Bubble>
      {phase === 'think' && <Bubble who="student" muted><span className="animate-pulse">thinking…</span></Bubble>}
      {shownAnswer && <Bubble who="student">“<StreamingText text={q.answer} stream={phase === 'answer'} />”</Bubble>}
      {noting && (
        <p className="pl-8 text-xs text-slate-500 inline-flex items-center gap-1.5">
          <PenLine className="w-3.5 h-3.5 animate-pulse" /> examiner noting…
        </p>
      )}
      {scored && (
        <div className="pl-8 flex flex-wrap items-center gap-2 pt-0.5">
          {q.criteria.map((c) => (
            <span key={c.id} className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full ${
              c.met ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-400'}`}>
              {c.met ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} {c.label}
            </span>
          ))}
          <span className="text-xs font-medium text-slate-600 tabular-nums ml-auto">{q.score}/{q.max}</span>
        </div>
      )}
    </div>
  );
}

function SignOff({ exam }: { exam: ScoredExam }) {
  const b = band(exam.percent);
  return (
    <div className="bg-white rounded-xl border-2 border-teal-500 p-5 flex items-center gap-4">
      <BadgeCheck className="w-8 h-8 text-teal-600 shrink-0" />
      <div className="flex-1">
        <p className="text-sm font-medium text-slate-900">Signed off — {exam.student}</p>
        <p className="text-xs text-slate-500">Final score {exam.score}/{exam.max}</p>
      </div>
      <span className="text-2xl font-bold text-teal-600 tabular-nums">{exam.percent}%</span>
      <span className={`text-[11px] px-2 py-0.5 rounded-full ${BAND_STYLE[b]}`}>{b}</span>
    </div>
  );
}

function ResultRow({ exam, open, onToggle }: { exam: ScoredExam; open: boolean; onToggle: () => void }) {
  const b = band(exam.percent);
  return (
    <div>
      <button onClick={onToggle} className="w-full flex items-center gap-3 px-5 py-3 text-left hover:bg-slate-50">
        {open ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
        <span className="flex-1 text-sm font-medium text-slate-900">{exam.student}</span>
        <span className="text-sm tabular-nums text-slate-700">{exam.score}/{exam.max}</span>
        <span className="text-sm font-semibold tabular-nums w-12 text-right">{exam.percent}%</span>
        <span className={`text-[11px] px-2 py-0.5 rounded-full ${BAND_STYLE[b]}`}>{b}</span>
      </button>
      {open && (
        <div className="px-5 pb-4 space-y-3">
          {exam.questions.map((q, i) => (
            <div key={i} className="border-l-2 border-slate-200 pl-3">
              <p className="text-sm font-medium text-slate-700">{q.question}</p>
              <p className="text-sm text-slate-800 mt-0.5 inline-flex items-start gap-1.5">
                <Quote className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-300" />
                <span className="italic">“{q.answer}”</span>
              </p>
              <ul className="mt-1.5 space-y-0.5">
                {q.criteria.map((c) => (
                  <li key={c.id} className="text-xs inline-flex items-center gap-1.5 w-full">
                    {c.met ? <Check className="w-3.5 h-3.5 text-green-600 shrink-0" /> : <X className="w-3.5 h-3.5 text-red-400 shrink-0" />}
                    <span className={c.met ? 'text-slate-700' : 'text-slate-400'}>{c.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
