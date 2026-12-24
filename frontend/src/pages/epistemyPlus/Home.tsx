import { Link } from 'react-router-dom';
import { Mic, ClipboardCheck, ShieldCheck, CloudOff, ChevronRight, Play, FastForward } from 'lucide-react';

// The unique Epistemy+ landing page — the only entry to the product. Two actions
// (run the exam day, review & sign off) plus the pilot's promises.

function ActionCard({ to, icon: Icon, title, body }: {
  to: string; icon: typeof Mic; title: string; body: string;
}) {
  return (
    <Link
      to={to}
      className="group flex items-start gap-4 bg-white rounded-xl border border-slate-200 p-5 hover:border-teal-400 hover:shadow-sm transition-all"
    >
      <div className="w-10 h-10 rounded-lg bg-teal-50 flex items-center justify-center shrink-0">
        <Icon className="w-5 h-5 text-teal-600" />
      </div>
      <div className="min-w-0">
        <p className="font-medium text-slate-900 flex items-center gap-1">
          {title} <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-teal-500 transition-colors" />
        </p>
        <p className="text-sm text-slate-500 mt-0.5">{body}</p>
      </div>
    </Link>
  );
}

export default function PlusHome() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Pharmacy oral-exam pilot</h1>
        <p className="text-sm text-slate-600 mt-1 max-w-2xl">
          Record and transcribe an oral exam while the professor examines and grades as usual.
          Epistemy+ scores alongside in shadow mode — the professor's grade always stands.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Link to="/plus/demo"
          className="group flex items-center gap-4 rounded-xl border border-teal-300 bg-teal-50 p-5 hover:bg-teal-100/70 transition-colors">
          <div className="w-10 h-10 rounded-lg bg-teal-600 flex items-center justify-center shrink-0">
            <Play className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <p className="font-medium text-teal-900 flex items-center gap-1">
              Live demo <ChevronRight className="w-4 h-4 text-teal-400 group-hover:text-teal-600 transition-colors" />
            </p>
            <p className="text-sm text-teal-800/80 mt-0.5">
              Speak into your mic — capture → transcribe → review, live, nothing kept.
            </p>
          </div>
        </Link>
        <Link to="/plus/demo/auto"
          className="group flex items-center gap-4 rounded-xl border border-teal-300 bg-teal-50 p-5 hover:bg-teal-100/70 transition-colors">
          <div className="w-10 h-10 rounded-lg bg-teal-600 flex items-center justify-center shrink-0">
            <FastForward className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <p className="font-medium text-teal-900 flex items-center gap-1">
              Auto demo <ChevronRight className="w-4 h-4 text-teal-400 group-hover:text-teal-600 transition-colors" />
            </p>
            <p className="text-sm text-teal-800/80 mt-0.5">
              Sample students, questions, answers and scoring → a full class score view.
            </p>
          </div>
        </Link>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <ActionCard to="/plus/exam-day" icon={Mic} title="Run the exam day"
          body="Step through the class list — consent, record, next — one tap between students." />
        <ActionCard to="/plus/review" icon={ClipboardCheck} title="Review & sign off"
          body="Score first, then see quote-backed suggestions, then sign off each grade." />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex items-start gap-2 text-sm text-slate-600">
          <CloudOff className="w-4 h-4 text-teal-600 mt-0.5 shrink-0" />
          <span><span className="font-medium text-slate-800">Never loses an exam.</span> Audio is saved on the device first, then uploaded — a dropped connection costs nothing.</span>
        </div>
        <div className="flex items-start gap-2 text-sm text-slate-600">
          <ShieldCheck className="w-4 h-4 text-teal-600 mt-0.5 shrink-0" />
          <span><span className="font-medium text-slate-800">Consent first.</span> Recording only begins after the student agrees; a student who declines is examined on paper.</span>
        </div>
        <div className="flex items-start gap-2 text-sm text-slate-600">
          <ClipboardCheck className="w-4 h-4 text-teal-600 mt-0.5 shrink-0" />
          <span><span className="font-medium text-slate-800">The professor decides.</span> No AI output is shown until your grade is in, and every suggestion carries a transcript quote.</span>
        </div>
      </div>
    </div>
  );
}
