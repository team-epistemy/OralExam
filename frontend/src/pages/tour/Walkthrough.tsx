import { useEffect, useMemo, useState } from 'react';
import {
  GraduationCap, Upload, CalendarDays, Network, ClipboardList, Check, Pencil,
  Bell, Mic, HelpCircle, User, BarChart3, ChevronRight, ChevronLeft, RotateCcw, Lightbulb, Quote,
} from 'lucide-react';
import {
  SCHEDULE, CONCEPTS, EDGES, QUESTIONS, STUDENT_EXAM, STUDENT_SCORE,
  CLASS_PERF, WEAK_TOPIC, SUBTOPICS, RECOMMENDATION,
} from './tourData';

// ── timed sub-step engine ────────────────────────────────────────────────────
function useAutoSteps(count: number, stepMs = 1100) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (step >= count - 1) return;
    const h = setTimeout(() => setStep((s) => s + 1), stepMs);
    return () => clearTimeout(h);
  }, [step, count, stepMs]);
  return { step };
}

function StreamingText({ text, stream }: { text: string; stream: boolean }) {
  const words = useMemo(() => text.split(/\s+/).filter(Boolean), [text]);
  const [n, setN] = useState(stream ? 0 : words.length);
  useEffect(() => {
    if (!stream) { setN(words.length); return; }
    setN(0);
    let i = 0;
    const h = setInterval(() => { i += 1; setN(i); if (i >= words.length) clearInterval(h); }, 70);
    return () => clearInterval(h);
  }, [text, stream, words.length]);
  return <>{words.slice(0, n).join(' ')}{stream && n < words.length ? ' ▋' : ''}</>;
}

function masteryColor(m: number): string {
  return m >= 0.8 ? 'bg-green-500' : m >= 0.6 ? 'bg-amber-500' : 'bg-red-500';
}

function Bars({ rows, highlight }: { rows: { label: string; mastery: number }[]; highlight?: string }) {
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.label} className={`flex items-center gap-3 ${highlight && r.label === highlight ? 'opacity-100' : highlight ? 'opacity-50' : ''}`}>
          <span className="w-56 shrink-0 text-sm text-navy/80 truncate">{r.label}</span>
          <div className="flex-1 h-3 bg-navy/10 rounded-full overflow-hidden">
            <div className={`h-full rounded-full transition-all duration-700 ${masteryColor(r.mastery)}`} style={{ width: `${Math.round(r.mastery * 100)}%` }} />
          </div>
          <span className="w-10 text-right text-xs tabular-nums text-navy/60">{Math.round(r.mastery * 100)}%</span>
        </div>
      ))}
    </div>
  );
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`bg-white rounded-xl border border-navy/10 shadow-sm p-5 ${className}`}>{children}</div>;
}

// ── Act 1: set up the course ─────────────────────────────────────────────────
function ActSetup() {
  const { step } = useAutoSteps(6, 1200);
  return (
    <div className="space-y-4">
      {step >= 0 && (
        <Card><p className="text-sm text-navy/70 inline-flex items-center gap-2"><GraduationCap className="w-4 h-4 text-gold" /> Signed in as <span className="font-medium text-navy">Prof. Rao · UGBA 103 Finance</span></p></Card>
      )}
      {step >= 1 && (
        <Card>
          <p className="text-sm font-medium text-navy inline-flex items-center gap-2"><Upload className="w-4 h-4 text-gold" /> Syllabus uploaded</p>
          <p className="mt-1 text-xs text-navy/50">ugba103-syllabus.pdf · parsed into the course schedule</p>
        </Card>
      )}
      {step >= 2 && (
        <Card>
          <p className="text-sm font-medium text-navy inline-flex items-center gap-2 mb-2"><CalendarDays className="w-4 h-4 text-gold" /> Class schedule</p>
          <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1">
            {SCHEDULE.map((s) => (
              <div key={s.week} className="flex justify-between text-sm border-b border-navy/5 py-1">
                <span className="text-navy/50">{s.week}</span><span className="text-navy/90">{s.topic}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
      {step >= 3 && (
        <Card><p className="text-sm text-navy/70 inline-flex items-center gap-2"><Upload className="w-4 h-4 text-gold" /> Materials uploaded — <span className="text-navy/50">lecture-notes.pdf · slides-wk1-6.pdf</span></p></Card>
      )}
      {step >= 4 && (
        <Card>
          <p className="text-sm font-medium text-navy inline-flex items-center gap-2 mb-3">
            <Network className="w-4 h-4 text-gold" /> {step >= 5 ? 'Concept graph built from the materials' : 'Building concept graph…'}
          </p>
          {step >= 5 && <ConceptGraph />}
        </Card>
      )}
    </div>
  );
}

function ConceptGraph() {
  const { step } = useAutoSteps(CONCEPTS.length + 1, 450);
  const shown = new Set(CONCEPTS.slice(0, step + 1).map((c) => c.id));
  const pos = Object.fromEntries(CONCEPTS.map((c) => [c.id, c]));
  return (
    <svg viewBox="0 0 480 280" className="w-full h-64">
      {EDGES.map((e, i) => {
        const a = pos[e.from]; const b = pos[e.to];
        const on = shown.has(e.from) && shown.has(e.to);
        return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
          stroke="#9B7530" strokeWidth={1.5} strokeOpacity={on ? 0.5 : 0} className="transition-opacity duration-500" />;
      })}
      {CONCEPTS.map((c) => {
        const on = shown.has(c.id);
        return (
          <g key={c.id} className="transition-all duration-500" style={{ opacity: on ? 1 : 0 }}>
            <rect x={c.x - 52} y={c.y - 13} width={104} height={26} rx={13} fill="#1B2A4A" />
            <text x={c.x} y={c.y + 4} textAnchor="middle" fontSize={9.5} fill="#F5F0E8">{c.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ── Act 2: create a practice test ────────────────────────────────────────────
function ActBuild() {
  const { step } = useAutoSteps(5, 1300);
  const selected = ['Time Value of Money', 'Bond Pricing', 'Diversification & CAPM'];
  const edited = new Set(['q1', 'q4']);
  return (
    <div className="space-y-4">
      <Card>
        <p className="text-sm font-medium text-navy inline-flex items-center gap-2 mb-2"><ClipboardList className="w-4 h-4 text-gold" /> New practice check — pick topics</p>
        <div className="flex flex-wrap gap-2">
          {SCHEDULE.map((s) => {
            const on = step >= 1 && selected.includes(s.topic);
            return <span key={s.topic} className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${on ? 'bg-navy text-white border-navy' : 'bg-white text-navy/60 border-navy/20'}`}>{s.topic}</span>;
          })}
        </div>
      </Card>
      {step >= 2 && (
        <Card>
          <p className="text-sm font-medium text-navy mb-2">{step >= 4 ? 'Published · 48 students notified' : 'Generated questions'}</p>
          <div className="space-y-2">
            {QUESTIONS.map((q) => (
              <div key={q.id} className="border-b border-navy/5 pb-2">
                <p className="text-sm text-navy/90 inline-flex items-start gap-1.5">
                  {step >= 3 && edited.has(q.id) && <Pencil className="w-3 h-3 mt-1 text-gold shrink-0" />}
                  {q.text}
                  {step >= 3 && edited.has(q.id) && <span className="text-[10px] text-gold ml-1 mt-0.5">edited</span>}
                </p>
                <p className="text-[11px] text-navy/40">{q.topic} · {q.source}</p>
              </div>
            ))}
          </div>
          {step >= 4 && <p className="mt-3 text-sm text-green-700 inline-flex items-center gap-1.5"><Check className="w-4 h-4" /> Published to the class</p>}
        </Card>
      )}
    </div>
  );
}

// ── Act 3: student takes the practice test ───────────────────────────────────
function ActStudent() {
  const { step } = useAutoSteps(STUDENT_EXAM.length + 2, 1700);
  const turnsShown = Math.min(step, STUDENT_EXAM.length);
  const submitted = step >= STUDENT_EXAM.length + 1;
  return (
    <div className="space-y-4">
      <Card className="bg-navy text-parchment border-navy">
        <p className="text-sm inline-flex items-center gap-2"><Bell className="w-4 h-4 text-gold-light" /> New practice check: <span className="font-medium">Finance — TVM & Bonds</span></p>
        <p className="text-xs text-parchment/60 mt-1">Student signed in · starting the check</p>
      </Card>
      <Card>
        <div className="space-y-2.5">
          {STUDENT_EXAM.slice(0, turnsShown).map((t, i) => {
            const isLast = i === turnsShown - 1;
            const examiner = t.speaker === 'examiner';
            return (
              <div key={i} className="flex items-start gap-2">
                <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${examiner ? 'bg-navy/10' : 'bg-gold/15'}`}>
                  {examiner ? <Mic className="w-3.5 h-3.5 text-navy/70" /> : <User className="w-3.5 h-3.5 text-gold" />}
                </div>
                <p className={`text-sm ${examiner ? 'text-navy/80 font-medium' : 'text-navy'}`}>
                  {t.kind === 'clarify' && <span className="text-[10px] text-gold mr-1 inline-flex items-center gap-0.5"><HelpCircle className="w-3 h-3" />clarify</span>}
                  <StreamingText text={t.text} stream={isLast} />
                </p>
              </div>
            );
          })}
          {turnsShown === 0 && <p className="text-sm text-navy/40">Starting…</p>}
        </div>
      </Card>
      {submitted && (
        <Card>
          <p className="text-sm font-medium text-navy mb-2">Submitted — your result</p>
          <div className="flex items-center gap-4">
            <span className="text-3xl font-bold text-gold tabular-nums">{STUDENT_SCORE.overall}%</span>
            <div className="flex flex-wrap gap-2">
              {STUDENT_SCORE.topics.map((t) => (
                <span key={t.topic} className={`text-[11px] px-2 py-0.5 rounded-full ${t.band === 'strong' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>{t.topic}: {t.band}</span>
              ))}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

// ── Act 4: professor reviews class performance ───────────────────────────────
function ActInsights() {
  const { step } = useAutoSteps(5, 1500);
  return (
    <div className="space-y-4">
      <Card className="bg-navy text-parchment border-navy">
        <p className="text-sm inline-flex items-center gap-2"><Bell className="w-4 h-4 text-gold-light" /> Deadline passed — <span className="font-medium">42 of 48 completed</span></p>
      </Card>
      {step >= 1 && (
        <Card>
          <p className="text-sm font-medium text-navy inline-flex items-center gap-2 mb-3"><BarChart3 className="w-4 h-4 text-gold" /> Class performance by topic</p>
          <Bars rows={CLASS_PERF.map((r) => ({ label: r.topic, mastery: r.mastery }))} highlight={step >= 2 ? WEAK_TOPIC : undefined} />
          {step >= 2 && <p className="mt-2 text-xs text-navy/50">Opening the weakest topic — {WEAK_TOPIC}…</p>}
        </Card>
      )}
      {step >= 3 && (
        <Card>
          <p className="text-sm font-medium text-navy mb-3">{WEAK_TOPIC} — sub-topic mastery</p>
          <Bars rows={SUBTOPICS} />
        </Card>
      )}
      {step >= 4 && (
        <Card className="border-gold/40 bg-gold/5">
          <p className="text-sm font-semibold text-navy inline-flex items-center gap-2"><Lightbulb className="w-4 h-4 text-gold" /> {RECOMMENDATION.headline}</p>
          <p className="mt-1.5 text-sm text-navy/80">{RECOMMENDATION.detail}</p>
          <p className="mt-2 text-xs text-navy/60 inline-flex items-start gap-1.5"><Quote className="w-3.5 h-3.5 mt-0.5 shrink-0 text-navy/30" /><span className="italic">{RECOMMENDATION.evidence}</span></p>
          <p className="mt-2 text-sm text-gold-light font-medium">{RECOMMENDATION.action}</p>
        </Card>
      )}
    </div>
  );
}

// ── shell ────────────────────────────────────────────────────────────────────
const ACTS = [
  { title: 'Set up the course', sub: 'Syllabus → schedule → concept graph', render: () => <ActSetup /> },
  { title: 'Create a practice check', sub: 'Pick topics → edit → publish', render: () => <ActBuild /> },
  { title: 'Student takes it', sub: 'Speak, clarify, submit, score', render: () => <ActStudent /> },
  { title: 'Review the class', sub: 'Aggregate → sub-topics → weakness', render: () => <ActInsights /> },
];

export default function Walkthrough() {
  const [act, setAct] = useState(0);
  const [nonce, setNonce] = useState(0);   // bump to replay the current act
  const A = ACTS[act];
  return (
    <div className="min-h-screen bg-parchment">
      <header className="bg-navy border-b-2 border-gold px-4 lg:px-8 py-3 flex items-center gap-3">
        <GraduationCap className="w-5 h-5 text-gold" />
        <span className="font-heading text-base text-parchment"><span className="text-gold">E</span>pistemy</span>
        <span className="text-parchment/50 text-sm">· product tour</span>
      </header>

      <div className="max-w-3xl mx-auto p-4 lg:p-8 space-y-6">
        <div className="flex items-center gap-2">
          {ACTS.map((a, i) => (
            <button key={i} onClick={() => { setAct(i); setNonce((n) => n + 1); }}
              className={`flex-1 text-left rounded-lg border px-3 py-2 transition-colors ${
                i === act ? 'border-gold bg-white' : 'border-navy/10 bg-white/50 hover:bg-white'}`}>
              <p className={`text-xs font-medium ${i === act ? 'text-navy' : 'text-navy/50'}`}>{i + 1}. {a.title}</p>
              <p className="text-[10px] text-navy/40 truncate">{a.sub}</p>
            </button>
          ))}
        </div>

        <div key={`${act}-${nonce}`} className="min-h-[20rem]">{A.render()}</div>

        <div className="flex items-center justify-between pt-2">
          <button onClick={() => setAct((a) => Math.max(0, a - 1))} disabled={act === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm text-navy/70 rounded-lg border border-navy/15 disabled:opacity-30 hover:bg-white">
            <ChevronLeft className="w-4 h-4" /> Back
          </button>
          <button onClick={() => setNonce((n) => n + 1)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm text-navy/60 hover:text-gold">
            <RotateCcw className="w-3.5 h-3.5" /> Replay act
          </button>
          {act < ACTS.length - 1 ? (
            <button onClick={() => { setAct((a) => a + 1); setNonce((n) => n + 1); }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-navy text-white rounded-lg hover:bg-navy-light">
              Next <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <button onClick={() => { setAct(0); setNonce((n) => n + 1); }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-gold text-white rounded-lg hover:bg-gold-light">
              <RotateCcw className="w-4 h-4" /> Start over
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
