import { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Users, BarChart3, CheckCircle2, ChevronDown, ChevronUp, X, Save, Loader2, AlertTriangle, Mail, CalendarClock } from 'lucide-react';
import { get, post } from '../../api/client';
import { getDeadlineDigest } from '../../api/deadlineDigest';
import { updateAssignmentSettings } from '../../api/assignments';
import { getTurnAudio, type QuestionSource } from '../../api/exam';
import { orderSessionsLowestFirst } from '../../lib/roster';
import { isActAs } from '../../lib/actAs';
import QuestionSourceLine from '../../components/QuestionSourceLine';
import { Breadcrumbs } from '../../components/Breadcrumbs';
import { useToast } from '../../components/Toast';
import { Volume2 } from 'lucide-react';
import { DEFAULT_MAX_TURNS, MAX_TURNS_LIMIT, MAX_ATTEMPTS_LIMIT, defaultAttemptsFor } from '../../config';

// Re-listen to a recorded answer (Phase B): fetch a short-lived presigned URL on
// demand and play it inline, so a professor can confirm a suspected mishear.
function AnswerAudio({ turnId }: { turnId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(false);
  if (url) return <audio controls src={url} className="mt-1 h-8 w-full max-w-sm" />;
  return (
    <button
      type="button"
      disabled={loading}
      onClick={async () => {
        setLoading(true); setErr(false);
        try {
          const r = await getTurnAudio(turnId);
          if (r.url) setUrl(r.url); else setErr(true);
        } catch { setErr(true); } finally { setLoading(false); }
      }}
      className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50"
    >
      <Volume2 className="w-3 h-3" /> {loading ? 'Loading…' : err ? 'Recording unavailable' : 'Listen to recording'}
    </button>
  );
}

interface SessionSummary {
  session_id: string;
  student_id: string;
  student_email: string;
  status: string;
  overall_eds: number | null;
  completed_at: string | null;
  anonymized?: boolean;
  integrity_flags?: Record<string, number | string[]>;
  concept_summary?: string;                 // P-P-3.1: "Strong on X; needs work on Y."
  mastery_band?: string;
  weak_topics?: string[];
}

// Compact "3 tab-switches · 2 pastes" summary from the integrity counts.
const INTEGRITY_LABELS: Record<string, string> = {
  tab_hidden: 'tab-switch', window_blur: 'left window', paste: 'paste',
  copy: 'copy', context_menu: 'right-click', fullscreen_exit: 'left fullscreen',
  navigate_away: 'left the portal',
};
// integrity_flags holds numeric counters plus navigate_destinations (a string[]).
type IntegrityFlags = Record<string, number | string[]>;
function integritySummary(flags?: IntegrityFlags): string {
  if (!flags) return '';
  const parts = Object.entries(flags)
    .filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${INTEGRITY_LABELS[k] || k}${n > 1 && !/s$/.test(INTEGRITY_LABELS[k] || k) ? 's' : ''}`);
  return parts.join(' · ');
}
// Off-portal destinations logged during the exam (S-C-4.2), for professor review.
function navigateDestinations(flags?: IntegrityFlags): string[] {
  const d = flags?.['navigate_destinations'];
  return Array.isArray(d) ? d : [];
}

interface AssignmentDetail {
  assignment_id: string;
  course_id: string;
  title: string;
  question_ids: string[];
  config: Record<string, unknown>;
  status: string;
  created_at: string | null;
  deadline_at: string | null;
  assignment_type?: 'practice' | 'assignment' | 'exam';
}

interface SessionGrade {
  session_id: string;
  status: string;
  total_eds: number;
  turns_evaluated: number;
  evaluations: TurnEvaluation[];
  grade_id?: string | null;
  final_score?: number;
  overall_comment?: string;
  component_scores?: Record<string, unknown>;
  released_at?: string | null;
  anonymized?: boolean;
}

interface TurnEvaluation {
  turn_index: number;
  sub_turn_index?: number;
  question_text?: string;
  question_sources?: QuestionSource[];   // professor-only provenance
  student_answer?: string;
  eds_score: number;
  eds_bucket: string;
  answered: boolean;
  adequate: boolean;
  eds_delta: number;
  feedback?: string;
  rationale?: string;
  transcription_suspect?: boolean;
  turn_id?: string;
  has_audio?: boolean;
  components?: {
    node_coverage?: number | null;
    edge_coverage?: number | null;
    recitation_gate?: number | null;
    nodes_detected?: string[];
    edges_demonstrated?: number[];
  };
}

interface GradeReleaseResponse {
  assignment_id: string;
  grades_released: number;
  grades: Array<{ session_id: string; student_id: string; grade_id: string; final_score?: number; status: string }>;
}

// Band thresholds mirror the backend EDS buckets (high >= 0.7, medium >= 0.3,
// low) so the row Band and the per-question bucket tell the same story:
//   Advanced >= 70 · Intermediate 30-69 · Beginner < 30.
function edsColor(score: number | null): string {
  if (score === null) return 'text-gray-400';
  if (score >= 70) return 'text-green-600';
  if (score >= 30) return 'text-yellow-600';
  return 'text-red-600';
}

function edsBgColor(score: number | null): string {
  if (score === null) return 'bg-gray-50';
  if (score >= 70) return 'bg-green-50';
  if (score >= 30) return 'bg-yellow-50';
  return 'bg-red-50';
}

function edsBand(score: number | null): string {
  if (score === null) return 'N/A';
  if (score >= 70) return 'Advanced';
  if (score >= 30) return 'Intermediate';
  return 'Beginner';
}

function groupByQuestion(evals: TurnEvaluation[]) {
  const map = new Map<number, TurnEvaluation[]>();
  for (const ev of evals) {
    const arr = map.get(ev.turn_index) || [];
    arr.push(ev);
    map.set(ev.turn_index, arr);
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([turn_index, attempts]) => {
      attempts.sort((a, b) => (a.sub_turn_index ?? 0) - (b.sub_turn_index ?? 0));
      const best = attempts.reduce((m, e) => (e.eds_score > m.eds_score ? e : m), attempts[0]);
      return {
        turn_index,
        question_text: attempts.find((a) => a.question_text)?.question_text || '',
        question_sources: attempts.find((a) => a.question_sources?.length)?.question_sources,
        eds_score: best.eds_score,
        eds_bucket: best.eds_bucket,
        // Any attempt the examiner flagged as a likely speech-to-text error.
        transcription_suspect: attempts.some((a) => a.transcription_suspect),
        attempts,
      };
    });
}

function statusBadge(status: string) {
  if (status === 'completed') {
    return <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-medium">Completed</span>;
  }
  if (status === 'active') {
    return <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-medium">In Progress</span>;
  }
  return <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium">{status}</span>;
}

export default function GradeView() {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [expandedSession, setExpandedSession] = useState<string | null>(null);
  const [showReleasePreview, setShowReleasePreview] = useState(false);
  const [showDigest, setShowDigest] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const { data: assignment, isLoading: loadingAssignment } = useQuery({
    queryKey: ['assignment', assignmentId],
    queryFn: () => get<AssignmentDetail>(`/api/assignments/${assignmentId}`),
    enabled: !!assignmentId,
  });

  // Course name for the breadcrumb trail (assignment detail carries only the id).
  const { data: course } = useQuery({
    queryKey: ['course', assignment?.course_id],
    queryFn: () => get<{ name: string }>(`/api/courses/${assignment!.course_id}`),
    enabled: !!assignment?.course_id,
  });

  const { data: sessions = [], isLoading: loadingSessions } = useQuery({
    queryKey: ['assignment-sessions', assignmentId],
    queryFn: () => get<SessionSummary[]>(`/api/assignments/${assignmentId}/sessions`),
    enabled: !!assignmentId,
  });

  // Deadline-digest preview (P-P-4.2) — fetched lazily when the professor opens it.
  const { data: digest, isLoading: loadingDigest } = useQuery({
    queryKey: ['deadline-digest', assignment?.course_id, assignmentId],
    queryFn: () => getDeadlineDigest(assignment!.course_id, assignmentId!),
    enabled: showDigest && !!assignment?.course_id && !!assignmentId,
  });

  // Deadline / time-limit / attempts settings (P-S-4.1).
  const settingsMutation = useMutation({
    mutationFn: (body: { deadline_at?: string | null; time_limit_minutes?: number | null; max_attempts?: number | null; max_turns?: number | null; hint_penalty?: number | null; max_hint_rungs?: number | null; execution_weight?: number | null }) =>
      updateAssignmentSettings(assignmentId!, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assignment', assignmentId] });
      toast.success('Settings saved');
      setShowSettings(false);
    },
    onError: () => toast.error('Could not save settings'),
  });

  const releaseMutation = useMutation({
    mutationFn: () => post<GradeReleaseResponse>(`/api/assignments/${assignmentId}/grades/release`, {}),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['assignment-sessions', assignmentId] });
      setShowReleasePreview(false);
      toast.success(`Grades released for ${data.grades_released} session${data.grades_released === 1 ? '' : 's'}`);
    },
    onError: () => toast.error('Could not release grades. Please try again.'),
  });

  const completedSessions = sessions.filter((s) => s.status === 'completed');
  const totalStudents = sessions.length;
  const completionRate = totalStudents > 0 ? Math.round((completedSessions.length / totalStudents) * 100) : 0;
  const averageEds = completedSessions.length > 0
    ? Math.round(completedSessions.reduce((sum, s) => sum + (s.overall_eds || 0), 0) / completedSessions.length)
    : 0;

  if (loadingAssignment || loadingSessions) {
    return (
      <div className="flex items-center justify-center py-16">
        <p className="text-sm text-gray-500">Loading grade data...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <Breadcrumbs
            className="mb-2"
            items={[
              { label: 'Courses', to: '/professor/dashboard' },
              ...(assignment?.course_id
                ? [{ label: course?.name || 'Course', to: `/professor/courses/${assignment.course_id}` }]
                : []),
              { label: assignment?.title || 'Assignment' },
              { label: 'Results' },
            ]}
          />
          <h1 className="text-xl font-bold text-gray-900">{assignment?.title || 'Assignment Grades'}</h1>
          <p className="text-sm text-gray-500 mt-1">Review responses, adjust grades &amp; comments, then release.</p>
        </div>
        <div className="flex items-center gap-2">
          {!isActAs() && (
          <button
            onClick={() => setShowSettings(true)}
            className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors"
            title="Set the deadline, time limit, and attempts"
          >
            <CalendarClock className="w-4 h-4" />
            Deadline &amp; settings
          </button>
          )}
          <button
            onClick={() => setShowDigest(true)}
            className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors"
            title="Preview the deadline summary emailed to instructors"
          >
            <Mail className="w-4 h-4" />
            Preview deadline email
          </button>
          {!isActAs() && (
          <button
            onClick={() => setShowReleasePreview(true)}
            disabled={completedSessions.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <CheckCircle2 className="w-4 h-4" />
            Release Grades
          </button>
          )}
        </div>
      </div>

      {releaseMutation.isSuccess && (
        <div className="p-3 bg-green-50 border border-green-200 rounded-lg text-sm text-green-700">
          Grades released for {releaseMutation.data.grades_released} session(s).
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-blue-50 rounded-lg flex items-center justify-center"><Users className="w-5 h-5 text-blue-600" /></div>
            <div><p className="text-2xl font-bold text-gray-900">{totalStudents}</p><p className="text-xs text-gray-500">Total Students</p></div>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-green-50 rounded-lg flex items-center justify-center"><BarChart3 className="w-5 h-5 text-green-600" /></div>
            <div><p className="text-2xl font-bold text-gray-900">{averageEds}</p><p className="text-xs text-gray-500">Average EDS</p></div>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-purple-50 rounded-lg flex items-center justify-center"><CheckCircle2 className="w-5 h-5 text-purple-600" /></div>
            <div><p className="text-2xl font-bold text-gray-900">{completionRate}%</p><p className="text-xs text-gray-500">Completion Rate</p></div>
          </div>
        </div>
      </div>

      {/* Sessions Table */}
      {sessions.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
          <Users className="w-8 h-8 text-gray-300 mx-auto mb-3" />
          <p className="text-sm text-gray-500">No students have started this assignment yet.</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <table className="w-full">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left text-xs font-medium text-gray-500 uppercase tracking-wide px-5 py-3">Student</th>
                <th className="text-left text-xs font-medium text-gray-500 uppercase tracking-wide px-5 py-3">Status</th>
                <th className="text-left text-xs font-medium text-gray-500 uppercase tracking-wide px-5 py-3">EDS Score</th>
                <th className="text-left text-xs font-medium text-gray-500 uppercase tracking-wide px-5 py-3">Band</th>
                <th className="text-left text-xs font-medium text-gray-500 uppercase tracking-wide px-5 py-3">Completed</th>
                <th className="text-left text-xs font-medium text-gray-500 uppercase tracking-wide px-5 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {orderSessionsLowestFirst(sessions).map((session) => (
                <SessionRow
                  key={session.session_id}
                  session={session}
                  assignmentId={assignmentId!}
                  expanded={expandedSession === session.session_id}
                  onToggle={() => setExpandedSession(expandedSession === session.session_id ? null : session.session_id)}
                  queryClient={queryClient}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showReleasePreview && (
        <ReleasePreviewModal
          title={assignment?.title || 'Assignment'}
          sessions={completedSessions}
          onClose={() => setShowReleasePreview(false)}
          onConfirm={() => releaseMutation.mutate()}
          releasing={releaseMutation.isPending}
        />
      )}

      {showSettings && (
        <SettingsModal
          deadlineAt={assignment?.deadline_at ?? null}
          timeLimit={(assignment?.config?.['time_limit_minutes'] as number | undefined) ?? null}
          maxAttempts={(assignment?.config?.['max_attempts'] as number | undefined) ?? null}
          maxTurns={(assignment?.config?.['max_turns'] as number | undefined) ?? null}
          hintPenalty={(assignment?.config?.['hint_penalty'] as number | undefined) ?? null}
          maxHintRungs={(assignment?.config?.['max_hint_rungs'] as number | undefined) ?? null}
          executionWeight={(assignment?.config?.['execution_weight'] as number | undefined) ?? null}
          defaultAttempts={defaultAttemptsFor(assignment?.assignment_type)}
          saving={settingsMutation.isPending}
          onClose={() => setShowSettings(false)}
          onSave={(body) => settingsMutation.mutate(body)}
        />
      )}

      {showDigest && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={() => setShowDigest(false)}>
          <div className="bg-white rounded-xl shadow-xl max-w-lg w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                <Mail className="w-4 h-4 text-gray-500" /> Deadline email preview
              </h3>
              <button onClick={() => setShowDigest(false)} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5">
              {loadingDigest || !digest ? (
                <div className="flex items-center gap-2 text-sm text-gray-500 py-6 justify-center">
                  <Loader2 className="w-4 h-4 animate-spin" /> Building preview…
                </div>
              ) : (
                <>
                  <p className="text-xs text-gray-400 mb-1">Subject</p>
                  <p className="text-sm font-medium text-gray-900 mb-4">{digest.subject}</p>
                  <p className="text-xs text-gray-400 mb-1">Body</p>
                  <pre className="text-sm text-gray-700 whitespace-pre-wrap font-sans bg-gray-50 rounded-lg p-3 border border-gray-100">{digest.body}</pre>
                  <p className="text-[11px] text-gray-400 mt-3">
                    This is what instructors receive within an hour of the deadline. Scheduled sending ships with the email infra.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ISO (UTC) → value for a <input type="datetime-local"> in the viewer's local tz.
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function SettingsModal({ deadlineAt, timeLimit, maxAttempts, maxTurns, hintPenalty, maxHintRungs, executionWeight, defaultAttempts, saving, onClose, onSave }: {
  deadlineAt: string | null;
  timeLimit: number | null;
  maxAttempts: number | null;
  // Answers per question; null = DEFAULT_MAX_TURNS.
  maxTurns: number | null;
  // P-Q hint-ladder tuning (quantitative): EDS % cost per hint, and how many hints.
  hintPenalty: number | null;
  maxHintRungs: number | null;
  // P-Q execution weight: % of a quant question's EDS the final number is worth (0 = off).
  executionWeight: number | null;
  // Applied when Attempts is left blank (DEFAULT_MAX_ATTEMPTS by type).
  defaultAttempts: number;
  saving: boolean;
  onClose: () => void;
  onSave: (body: { deadline_at: string | null; time_limit_minutes: number | null; max_attempts: number | null; max_turns: number | null; hint_penalty: number | null; max_hint_rungs: number | null; execution_weight: number | null }) => void;
}) {
  const [deadline, setDeadline] = useState(toLocalInput(deadlineAt));
  const [limit, setLimit] = useState(timeLimit != null ? String(timeLimit) : '');
  const [attempts, setAttempts] = useState(maxAttempts != null ? String(maxAttempts) : '');
  const [turns, setTurns] = useState(maxTurns != null ? String(maxTurns) : '');
  // hintPenalty is stored as a 0..1 fraction; show it to the professor as a percentage.
  const [hintPct, setHintPct] = useState(hintPenalty != null ? String(Math.round(hintPenalty * 100)) : '');
  const [rungs, setRungs] = useState(maxHintRungs != null ? String(maxHintRungs) : '');
  // executionWeight is a 0..0.10 fraction; shown as a percentage.
  const [execPct, setExecPct] = useState(executionWeight != null ? String(Math.round(executionWeight * 100)) : '');

  const save = () => onSave({
    // local datetime → UTC ISO; empty clears the deadline
    deadline_at: deadline ? new Date(deadline).toISOString() : null,
    time_limit_minutes: limit ? Number(limit) : null,
    max_attempts: attempts ? Number(attempts) : null,
    max_turns: turns ? Number(turns) : null,
    hint_penalty: hintPct ? Number(hintPct) / 100 : null,
    max_hint_rungs: rungs ? Number(rungs) : null,
    execution_weight: execPct ? Number(execPct) / 100 : null,
  });

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl max-w-md w-full" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h3 className="text-sm font-semibold text-gray-900">Deadline &amp; settings</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Deadline</span>
            <input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)}
                   className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
            <span className="text-[11px] text-gray-400">In your local time. Clear it to remove the deadline. Drives reminders + auto-submit once the scheduler is live.</span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-gray-600">Time limit (min)</span>
              <input type="number" min={1} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="untimed"
                     className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-gray-600">Attempts</span>
              <input type="number" min={1} max={MAX_ATTEMPTS_LIMIT} value={attempts} onChange={(e) => setAttempts(e.target.value)} placeholder={`default (${defaultAttempts})`}
                     className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              <span className="text-[11px] text-gray-400">Max times a student can take it. Blank = {defaultAttempts}.</span>
            </label>
          </div>
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Turns per question</span>
            <input type="number" min={1} max={MAX_TURNS_LIMIT} value={turns} onChange={(e) => setTurns(e.target.value)} placeholder={`default (${DEFAULT_MAX_TURNS})`}
                   className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
            <span className="text-[11px] text-gray-400">Max answers a student gives per question, including follow-ups (1–{MAX_TURNS_LIMIT}). Blank = {DEFAULT_MAX_TURNS}.</span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-gray-600">Hint cost (EDS %)</span>
              <input type="number" min={0} max={50} value={hintPct} onChange={(e) => setHintPct(e.target.value)} placeholder="default (5)"
                     className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              <span className="text-[11px] text-gray-400">EDS dropped per hint on a quantitative question. Blank = 5%.</span>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-gray-600">Hints offered</span>
              <input type="number" min={0} max={5} value={rungs} onChange={(e) => setRungs(e.target.value)} placeholder="default (2)"
                     className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              <span className="text-[11px] text-gray-400">Max graded hints before moving on (0–5). Blank = 2.</span>
            </label>
          </div>
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Final-answer weight (%)</span>
            <input type="number" min={0} max={10} value={execPct} onChange={(e) => setExecPct(e.target.value)} placeholder="off (0)"
                   className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
            <span className="text-[11px] text-gray-400">How much a quantitative question's final number counts (0–10%). Blank/0 = scored on reasoning only; students see a Final-answer field when above 0.</span>
          </label>
        </div>
        <div className="flex justify-end gap-2 px-5 py-4 border-t border-gray-100">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900">Cancel</button>
          <button onClick={save} disabled={saving}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : 'Save settings'}
          </button>
        </div>
      </div>
    </div>
  );
}

function SessionRow({
  session,
  assignmentId,
  expanded,
  onToggle,
  queryClient,
}: {
  session: SessionSummary;
  assignmentId: string;
  expanded: boolean;
  onToggle: () => void;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const { data: sessionGrade } = useQuery({
    queryKey: ['session-grade', session.session_id],
    queryFn: () => get<SessionGrade>(`/api/grades/${session.session_id}`),
    enabled: expanded,
  });

  return (
    <>
      <tr className="hover:bg-gray-50 cursor-pointer transition-colors" onClick={onToggle}>
        <td className="px-5 py-3">
          <p className="text-sm font-medium text-gray-900">{session.student_email}</p>
          {session.concept_summary && (
            <p className="mt-0.5 text-xs text-gray-500">{session.concept_summary}</p>
          )}
          {integritySummary(session.integrity_flags) && (
            <span className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700"
                  title="Client-side integrity signals during the exam — detection only, review in context.">
              <AlertTriangle className="w-3 h-3" /> {integritySummary(session.integrity_flags)}
            </span>
          )}
          {navigateDestinations(session.integrity_flags).length > 0 && (
            <p className="mt-0.5 text-[11px] text-amber-700/80 break-all"
               title="Off-portal destinations logged during the exam (where the browser exposed them).">
              left to: {navigateDestinations(session.integrity_flags).join(', ')}
            </p>
          )}
        </td>
        <td className="px-5 py-3">{statusBadge(session.status)}</td>
        <td className="px-5 py-3">
          <span className={`text-sm font-bold ${edsColor(session.overall_eds)}`}>
            {session.overall_eds !== null ? `${session.overall_eds}` : '--'}
          </span>
        </td>
        <td className="px-5 py-3">
          <span className={`text-xs px-2 py-0.5 rounded ${edsBgColor(session.overall_eds)} ${edsColor(session.overall_eds)} font-medium`}>
            {edsBand(session.overall_eds)}
          </span>
        </td>
        <td className="px-5 py-3">
          <span className="text-xs text-gray-500">{session.completed_at ? new Date(session.completed_at).toLocaleDateString() : '--'}</span>
        </td>
        <td className="px-5 py-3">
          {expanded ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={6} className="px-5 py-4 bg-gray-50 border-t border-gray-100">
            <SessionDetail sessionId={session.session_id} sessionGrade={sessionGrade} assignmentId={assignmentId} queryClient={queryClient} />
          </td>
        </tr>
      )}
    </>
  );
}

function SessionDetail({
  sessionId,
  sessionGrade,
  assignmentId,
  queryClient,
}: {
  sessionId: string;
  sessionGrade: SessionGrade | undefined;
  assignmentId: string;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  if (!sessionGrade) {
    return <p className="text-sm text-gray-500">Loading session details...</p>;
  }

  return (
    <div className="space-y-4">
      {sessionGrade.anonymized && (
        <div className="rounded-lg bg-blue-50 border border-blue-100 px-3 py-2 text-xs text-blue-800">
          Practice test — student identity is anonymized (shown as “Student N”). Answers and scores are shown so you can see how each response maps to its score.
        </div>
      )}
      {/* Per-question responses, scores, and reasoning */}
      {sessionGrade.evaluations && sessionGrade.evaluations.length > 0 ? (
        <div>
          <h4 className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">Responses &amp; Scoring</h4>
          <div className="space-y-3">
            {groupByQuestion(sessionGrade.evaluations).map((group) => (
              <div key={group.turn_index} className="bg-white rounded-lg border border-gray-100 p-4">
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-900">Q{group.turn_index + 1}. {group.question_text || 'Question'}</p>
                    <QuestionSourceLine sources={group.question_sources} />
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {group.transcription_suspect && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200"
                            title="An answer here looks like a possible speech-to-text error — review the transcript.">
                        <AlertTriangle className="w-3 h-3" /> Review — possible mishear
                      </span>
                    )}
                    <span className={`text-xs font-semibold whitespace-nowrap px-2 py-0.5 rounded ${edsBgColor(group.eds_score * 100)} ${edsColor(group.eds_score * 100)}`}>
                      {Math.round(group.eds_score * 100)} · {group.eds_bucket}
                    </span>
                  </div>
                </div>
                <div className="space-y-2">
                  {group.attempts.map((ev, i) => (
                    <div key={i} className="border-l-2 border-gray-100 pl-3">
                      {group.attempts.length > 1 && (
                        <p className="text-[11px] uppercase tracking-wide text-gray-400">{i === 0 ? 'Initial answer' : `Probe response ${i}`}</p>
                      )}
                      <p className="text-sm text-gray-700"><span className="text-gray-400">Answer:</span>{' '}{ev.student_answer || <em className="text-gray-400">no answer</em>}
                        {ev.transcription_suspect && (
                          <span className="ml-2 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700" title="This response may be a speech-to-text error.">
                            <AlertTriangle className="w-3 h-3" /> possible mishear
                          </span>
                        )}
                      </p>
                      {ev.has_audio && ev.turn_id && <AnswerAudio turnId={ev.turn_id} />}
                      {(ev.rationale || ev.feedback) && (
                        <div className="mt-2">
                          <p className="text-xs font-semibold uppercase tracking-wide text-gray-700">Scoring Details</p>
                          <p className="mt-0.5 text-sm text-gray-800 leading-relaxed">{ev.rationale || ev.feedback}</p>
                        </div>
                      )}
                      {ev.components && (
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-medium text-gray-700">
                          {/* authenticity (R) is captured but NOT part of the EDS score
                              (α·concepts + β·links; γ=0, no R-gate), so it's omitted here
                              to avoid implying it drives the number. */}
                          {ev.components.node_coverage != null && <span>concepts {Math.round(ev.components.node_coverage * 100)}%</span>}
                          {ev.components.edge_coverage != null && <span>causal links {Math.round(ev.components.edge_coverage * 100)}%</span>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-sm text-gray-500">No evaluations recorded for this session.</p>
      )}

      <GradeEditor sessionId={sessionId} sessionGrade={sessionGrade} assignmentId={assignmentId} queryClient={queryClient} />
    </div>
  );
}

function GradeEditor({
  sessionId,
  sessionGrade,
  assignmentId,
  queryClient,
}: {
  sessionId: string;
  sessionGrade: SessionGrade;
  assignmentId: string;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const toast = useToast();
  const actAs = isActAs();  // admin act-as: grades are read-only
  const [score, setScore] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setScore(sessionGrade.final_score != null ? String(Math.round(sessionGrade.final_score * 100)) : '');
    setComment(sessionGrade.overall_comment || '');
  }, [sessionGrade.final_score, sessionGrade.overall_comment]);

  const released = sessionGrade.status === 'released';

  const mutation = useMutation({
    mutationFn: () => post(`/api/grades/${sessionId}`, {
      score: score === '' ? null : Number(score),
      comment,
    }),
    onSuccess: () => {
      setSaved(true);
      queryClient.invalidateQueries({ queryKey: ['session-grade', sessionId] });
      queryClient.invalidateQueries({ queryKey: ['assignment-sessions', assignmentId] });
      setTimeout(() => setSaved(false), 2500);
      toast.success('Changes saved');
    },
    onError: () => toast.error('Could not save the grade. Please try again.'),
  });

  const handleSave = () => {
    if (score !== '') {
      const n = Number(score);
      if (Number.isNaN(n) || n < 0 || n > 100) {
        setError('Score must be between 0 and 100');
        return;
      }
    }
    setError('');
    mutation.mutate();
  };

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium text-gray-700">Grade &amp; comments</h4>
        {released && <span className="text-[11px] px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-medium">Released</span>}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Grade (0–100)</label>
          <input
            type="number" min={0} max={100} value={score}
            onChange={(e) => setScore(e.target.value)}
            disabled={actAs}
            className="w-full px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50 disabled:text-gray-500"
            placeholder="e.g. 75"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Overall comments (shown to the student)</label>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            disabled={actAs}
            className="w-full px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y disabled:bg-gray-50 disabled:text-gray-500"
            placeholder="Summarize strengths, gaps, and next steps for this student…"
          />
        </div>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex items-center gap-3">
        {!actAs && (
        <button
          onClick={handleSave}
          disabled={mutation.isPending}
          className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
        >
          {mutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          {mutation.isPending ? 'Saving…' : 'Save'}
        </button>
        )}
        {saved && <span className="text-xs text-green-600">Saved</span>}
        {released && <span className="text-[11px] text-gray-400">Edits update what the student sees.</span>}
      </div>
    </div>
  );
}

function ReleasePreviewModal({
  title,
  sessions,
  onClose,
  onConfirm,
  releasing,
}: {
  title: string;
  sessions: SessionSummary[];
  onClose: () => void;
  onConfirm: () => void;
  releasing: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl h-[88vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200">
          <div>
            <h3 className="text-sm font-semibold text-gray-900">Release preview</h3>
            <p className="text-xs text-gray-500">Exactly what each student will see once released.</p>
          </div>
          <button onClick={onClose} className="p-1.5 text-gray-500 hover:bg-gray-100 rounded" title="Close"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-gray-50">
          {sessions.length === 0 ? (
            <p className="text-sm text-gray-500">No completed sessions to release.</p>
          ) : (
            sessions.map((s) => <ReleasePreviewCard key={s.session_id} title={title} session={s} />)
          )}
        </div>

        <div className="flex items-center justify-end gap-3 px-5 py-3 border-t border-gray-200">
          <button onClick={onClose} className="text-sm px-4 py-2 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 transition-colors">Cancel</button>
          <button
            onClick={onConfirm}
            disabled={releasing || sessions.length === 0}
            className="inline-flex items-center gap-2 text-sm px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            {releasing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            {releasing ? 'Releasing…' : `Confirm & Release (${sessions.length})`}
          </button>
        </div>
      </div>
    </div>
  );
}

function ReleasePreviewCard({ title, session }: { title: string; session: SessionSummary }) {
  const { data: grade, isLoading } = useQuery({
    queryKey: ['session-grade', session.session_id],
    queryFn: () => get<SessionGrade>(`/api/grades/${session.session_id}`),
  });

  const scorePct = grade?.final_score != null ? Math.round(grade.final_score * 100) : session.overall_eds;
  const groups = grade?.evaluations ? groupByQuestion(grade.evaluations) : [];

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-gray-100 bg-gray-50">
        <p className="text-xs text-gray-500">{session.student_email}</p>
      </div>
      <div className="p-4 space-y-3">
        {/* Subject / Test title */}
        <div>
          <p className="text-[11px] uppercase tracking-wide text-gray-400">Assessment</p>
          <p className="text-sm font-semibold text-gray-900">{title}</p>
        </div>
        {/* Grade */}
        <div>
          <p className="text-[11px] uppercase tracking-wide text-gray-400">Grade</p>
          <p className={`text-2xl font-bold ${edsColor(scorePct ?? null)}`}>
            {scorePct != null ? scorePct : '--'}<span className="text-sm text-gray-400">/100</span>
            <span className={`ml-2 text-xs px-2 py-0.5 rounded align-middle ${edsBgColor(scorePct ?? null)} ${edsColor(scorePct ?? null)}`}>{edsBand(scorePct ?? null)}</span>
          </p>
        </div>
        {/* Overall comments */}
        <div>
          <p className="text-[11px] uppercase tracking-wide text-gray-400">Overall comments</p>
          {isLoading ? (
            <p className="text-sm text-gray-400">Loading…</p>
          ) : grade?.overall_comment ? (
            <p className="text-sm text-gray-700 whitespace-pre-wrap">{grade.overall_comment}</p>
          ) : (
            <p className="text-sm text-gray-400 italic">No overall comment — students will see the auto summary.</p>
          )}
        </div>
        {/* Detailed feedback */}
        <div>
          <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">Detailed feedback</p>
          {groups.length === 0 ? (
            <p className="text-sm text-gray-400">No per-question feedback.</p>
          ) : (
            <ol className="space-y-2">
              {groups.map((g) => (
                <li key={g.turn_index} className="text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-gray-800 font-medium">Q{g.turn_index + 1}. {g.question_text || 'Question'}</p>
                    <span className={`text-xs font-semibold whitespace-nowrap ${edsColor(g.eds_score * 100)}`}>{Math.round(g.eds_score * 100)}/100</span>
                  </div>
                  {(() => {
                    const last = g.attempts[g.attempts.length - 1];
                    const why = last?.rationale || last?.feedback;
                    return why ? <p className="text-xs text-gray-500 mt-0.5">{why}</p> : null;
                  })()}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
