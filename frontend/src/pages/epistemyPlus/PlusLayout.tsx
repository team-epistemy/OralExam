import { Outlet, NavLink } from 'react-router-dom';
import { Stethoscope, LogOut, Home, Mic, ClipboardCheck } from 'lucide-react';
import { logout } from '../../api/auth';

// Epistemy+ is a separate product surface with its own shell — reached only at /plus,
// never linked from the OralExam nav. A distinct teal wordmark + a shadow-pilot banner
// make it obvious you've left the main app. Shared sign-in (same professor account).

const NAV = [
  { to: '/plus', label: 'Home', icon: Home, end: true },
  { to: '/plus/exam-day', label: 'Exam day', icon: Mic, end: false },
  { to: '/plus/review', label: 'Review', icon: ClipboardCheck, end: false },
];

export default function PlusLayout() {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="sticky top-0 z-30 bg-slate-900 border-b-2 border-teal-500 px-4 lg:px-8 py-3 flex items-center gap-4">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-teal-500/20 rounded-lg flex items-center justify-center">
            <Stethoscope className="w-4 h-4 text-teal-300" />
          </div>
          <span className="font-semibold text-base text-slate-100">
            Epistemy<span className="text-teal-400">+</span>
          </span>
        </div>
        <nav className="flex items-center gap-1 ml-2">
          {NAV.map((it) => (
            <NavLink
              key={it.to}
              to={it.to}
              end={it.end}
              className={({ isActive }) =>
                `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  isActive ? 'bg-teal-500/20 text-teal-200' : 'text-slate-300 hover:text-white hover:bg-white/10'
                }`}
            >
              <it.icon className="w-3.5 h-3.5" /> {it.label}
            </NavLink>
          ))}
        </nav>
        <div className="flex-1" />
        <button
          onClick={() => logout()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-200 border border-slate-600 hover:bg-white/10 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" /> Sign out
        </button>
      </header>

      {/* Shadow-pilot reminder: the professor's grade stands; Epistemy+ records alongside. */}
      <div className="bg-teal-50 border-b border-teal-200 px-4 lg:px-8 py-1.5 text-center text-xs text-teal-800">
        Shadow pilot — the professor examines and grades as usual; Epistemy+ records and scores alongside.
      </div>

      <main className="flex-1 w-full max-w-5xl mx-auto p-4 lg:p-8"><Outlet /></main>
    </div>
  );
}
