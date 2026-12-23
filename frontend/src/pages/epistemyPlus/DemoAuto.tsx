import { useEffect, useMemo, useState } from 'react';
import { Play, RotateCcw, Check, X, ChevronDown, ChevronRight, Quote } from 'lucide-react';
import { scoreCohort, band, type ScoredExam } from '../../epistemyPlus/autoScore';
import { SAMPLE_EXAMS } from '../../epistemyPlus/sampleExam';

// Full auto demo: no mic, no setup. Plays through sample students (scripted pharmacy
// Q&A), scores each against a rubric (deterministic, inspectable — a stand-in for the
// Sprint-3 LLM scorer), and ends on a class score view with per-student drill-down.

type Phase = 'idle' | 'running' | 'done';
const STEP_MS = 800;

const BAND_STYLE: Record<string, string> = {
  strong: 'bg-green-100 text-green-700',
  developing: 'bg-amber-100 text-amber-700',
  'needs work': 'bg-red-100 text-red-700',
};

export default function DemoAuto() {
  const { results, average } = useMemo(() => scoreCohort(SAMPLE_EXAMS), []);
  const [phase, setPhase] = useState<Phase>('idle');
  const [revealed, setRevealed] = useState(0);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (phase !== 'running') return;
    if (revealed >= results.length) { setPhase('done'); return; }
    const h = setTimeout(() => setRevealed((n) => n + 1), STEP_MS);
    return () => clearTimeout(h);
  }, [phase, revealed, results.length]);

  function run() { setRevealed(0); setOpen(null); setPhase('running'); }

  if (phase === 'idle') {
    return (
      <div className="max-w-2xl mx-auto space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Auto demo — full exam day</h1>
        <p className="text-sm text-slate-600">
          Runs {results.length} sample students end to end — scripted questions and answers,
          scored against a rubric, finishing on the class score view. No microphone, no setup.
          The rubric scorer here is a deterministic stand-in for the Sprint-3 model.
        </p>
        <button onClick={run}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-teal-600 text-white rounded-lg text-sm font-medium hover:bg-teal-700">
          <Play className="w-4 h-4" /> Run auto demo
        </button>
      </div>
    );
  }

  const shown = phase === 'done' ? results : results.slice(0, revealed);

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold text-slate-900">
          {phase === 'running' ? 'Running exam day…' : 'Class results'}
        </h1>
        {phase === 'done' && (
          <button onClick={run} className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-teal-700">
            <RotateCcw className="w-3.5 h-3.5" /> Replay
          </button>
        )}
      </div>

      {phase === 'done' && (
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
      )}

      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
        {shown.map((r) => (
          <ExamRow key={r.id} exam={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />
        ))}
        {phase === 'running' && revealed < results.length && (
          <div className="px-5 py-3 text-sm text-slate-400">Examining {results[revealed]?.student}…</div>
        )}
      </div>
    </div>
  );
}

function ExamRow({ exam, open, onToggle }: { exam: ScoredExam; open: boolean; onToggle: () => void }) {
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
                    {c.met
                      ? <Check className="w-3.5 h-3.5 text-green-600 shrink-0" />
                      : <X className="w-3.5 h-3.5 text-red-400 shrink-0" />}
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
