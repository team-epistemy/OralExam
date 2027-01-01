import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Send, Loader2, CheckCircle, ChevronLeft, ChevronRight, Clock, Mic, Volume2, VolumeX, BookOpen, MessageSquare, AlertTriangle, ShieldAlert, Shuffle } from 'lucide-react';
import { downloadTranscriptPdf, examTranscript } from '../../transcript';
import { typeNoun, typeNounLower } from '../../assignmentType';
import { startExamSession, submitAnswer, getSessionStatus, completeSession, getAssignmentCase, publishAssignment, discardDraft, getAnswerAudioUrl, uploadAnswerAudio, recordIntegrityEvent, requestAlternateQuestion, getSessionEds, type IntegrityEvent } from '../../api/exam';
import type { CaseMaterial } from '../../api/exam';
import { demoMeta, demoCase, demoStart, demoAnswer, demoComplete, demoTts } from '../../api/demo';
import type { DemoAnswerResponse } from '../../api/demo';
import LiveKnowledgeGraph from '../../components/LiveKnowledgeGraph';
import { get } from '../../api/client';
import { API_BASE_URL } from '../../config';
import DocumentViewerModal from '../../components/DocumentViewerModal';
import { EDSGauge, EDSBreakdown, EDSExplainer } from '../../components/Eds';
import { mathPreview, insertToken, MATH_KEYS } from '../../lib/mathPreview';
import type { ExamQuestion, AnswerResponse, EDSComponents } from '../../api/exam';
import { DEFAULT_MAX_TURNS, TIMER_WARNING_SECONDS, TIMER_CRITICAL_SECONDS } from '../../config';

// ── Types ────────────────────────────────────────────────────────────────────

interface Turn {
  role: 'evaluator' | 'student';
  text: string;
  // P-Q: this examiner turn was a graded hint (costs a little EDS) — shown with a badge.
  hint?: boolean;
}

interface QuestionState {
  turns: Turn[];
  attempts: number;
  attempted: boolean;
  done: boolean;
  // The examiner offered to move on after the student couldn't answer. Surfaces a
  // "move to next question" control; cleared when the student submits another answer.
  offerMoveOn?: boolean;
  score: number;
  edsComponents: EDSComponents | null;
  // Grader's per-answer assessment (AnswerResponse.feedback). Never shown mid-exam
  // — surfaced only on the practice done-screen so students get formative feedback.
  feedback: string;
  // The one-per-question alternate (or the stress swap) has been used here.
  alternateUsed?: boolean;
  // Per-question follow-up budget from the backend (P-Q-2): turn depth scales with the
  // question's complexity. Falls back to the assignment-level maxTurns until an answer
  // response reveals it.
  maxTurns?: number;
}

type Phase = 'loading' | 'ready' | 'taking' | 'review' | 'done';

const STORAGE_KEY_PREFIX = 'epistemy_exam_';

// ── Session Persistence ─────────────────────────────────────────────────────

const EXAM_STATE_VERSION = 2;

interface SavedExamState {
  version: number;
  sessionId: string;
  questions: ExamQuestion[];
  qData: QuestionState[];
  current: number;
  startTime: number;
  durationMinutes: number | null;
}

function getStorageKey(assignmentId: string): string {
  return `${STORAGE_KEY_PREFIX}${assignmentId}`;
}

function saveExamState(assignmentId: string, state: SavedExamState): boolean {
  try {
    localStorage.setItem(getStorageKey(assignmentId), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function loadExamState(assignmentId: string): SavedExamState | null {
  try {
    const raw = localStorage.getItem(getStorageKey(assignmentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.version !== EXAM_STATE_VERSION) {
      clearExamState(assignmentId);
      return null;
    }
    return parsed as SavedExamState;
  } catch {
    clearExamState(assignmentId);
    return null;
  }
}

function clearExamState(assignmentId: string): void {
  localStorage.removeItem(getStorageKey(assignmentId));
}

// ── Assignment metadata ─────────────────────────────────────────────────────

interface AssignmentMeta {
  duration_minutes: number | null;
  question_count: number | null;
  assignment_type: string;
  text_first: boolean;
  // Optional per-answer time limit set by the professor; null/absent = no limit.
  answer_time_limit_seconds?: number | null;
  // Completed attempts vs. the limit (professor-set, else practice 5 / others 1).
  // Absent for demo links, which have their own server-side cap.
  max_attempts?: number;
  attempts_used?: number;
  // Answers allowed per question (professor-set, else 5). Enforced server-side too.
  max_turns?: number;
  // P-Q: >0 ⇒ quantitative questions show a typed Final-answer field. 0 = off (default).
  execution_weight?: number;
}

async function fetchAssignmentMeta(assignmentId: string): Promise<AssignmentMeta> {
  const data = await get<{ config?: { time_limit_minutes?: number; max_questions?: number; answer_time_limit_seconds?: number | null }; assignment_type?: string; text_first?: boolean; max_attempts?: number; attempts_used?: number; max_turns?: number; execution_weight?: number }>(`/api/assignments/${assignmentId}`);
  return {
    duration_minutes: data.config?.time_limit_minutes ?? null,
    question_count: data.config?.max_questions ?? null,
    assignment_type: data.assignment_type ?? 'assignment',
    text_first: data.text_first ?? true,
    answer_time_limit_seconds: data.config?.answer_time_limit_seconds ?? null,
    max_attempts: data.max_attempts,
    attempts_used: data.attempts_used,
    max_turns: data.max_turns,
    execution_weight: data.execution_weight ?? 0,
  };
}

// ── Concept Graph SVG ────────────────────────────────────────────────────────

interface ConceptNode {
  id: string;
  label: string;
  x: number;
  y: number;
}

interface ConceptEdge {
  from: string;
  to: string;
}

// Greedy word-wrap a concept label into at most `maxLines` lines of ~`maxChars`,
// appending an ellipsis when words are dropped. Labels render BELOW the node, so
// they get real horizontal room instead of being crammed inside the circle.
function wrapConceptLabel(label: string, maxChars = 12, maxLines = 2): string[] {
  // De-slugify: kebab/snake concept ids ("seed-round-financing") become readable
  // Title Case words that can actually WRAP ("Seed Round" / "Financing") instead of
  // being hard-truncated as one unbreakable token ("seed-round-f…"). Existing caps
  // are preserved (only the first letter of each word is upper-cased).
  const pretty = (label || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  // Break any single word longer than a line into chunks so it wraps instead of clips.
  const words: string[] = [];
  for (const w of pretty.split(/\s+/).filter(Boolean)) {
    if (w.length <= maxChars) words.push(w);
    else for (let i = 0; i < w.length; i += maxChars) words.push(w.slice(i, i + maxChars));
  }
  if (!words.length) return [''];
  const lines: string[] = [];
  let cur = '';
  let idx = 0;
  while (idx < words.length && lines.length < maxLines) {
    const w = words[idx];
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars || !cur) {
      cur = next;
      idx++;
    } else {
      lines.push(cur);
      cur = '';
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (idx < words.length && lines.length) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = (last.length > maxChars - 1 ? last.slice(0, maxChars - 1) : last) + '…';
  }
  return lines.map((l) => (l.length > maxChars + 1 ? l.slice(0, maxChars) + '…' : l));
}

function ConceptGraphSVG({
  questions,
  qData,
  currentIndex,
}: {
  questions: ExamQuestion[];
  qData: QuestionState[];
  currentIndex: number;
}) {
  // Derive unique topics and map question indices to them
  const topicOrder: string[] = [];
  const topicQuestionMap: Map<string, number[]> = new Map();

  questions.forEach((q, i) => {
    const topic = q.topic || `Q${i + 1}`;
    if (!topicOrder.includes(topic)) {
      topicOrder.push(topic);
      topicQuestionMap.set(topic, []);
    }
    topicQuestionMap.get(topic)!.push(i);
  });

  // 3-column grid; labels render BELOW each node (not inside the circle) so full
  // concept names stay legible. Geometry is tuned so the SVG scales up ~1:1 in the
  // widened sidebar and label text lands near ~13px on screen.
  const COLS = 3;
  const NODE_R = 18;
  const COL_GAP = 96;
  const ROW_GAP = 100;      // room for the node plus a 2-line label beneath it
  const PAD_X = 48;
  const PAD_Y = 24;         // top padding
  const LABEL_GAP = 12;     // node bottom → first label baseline
  const LABEL_LH = 13;      // label line height
  const LABEL_FS = 12.5;    // label font size (viewBox units)

  const nodes: ConceptNode[] = topicOrder.map((topic, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    return {
      id: topic,
      label: topic,
      x: PAD_X + col * COL_GAP,
      y: PAD_Y + row * ROW_GAP,
    };
  });

  // Edges: connect sequential unique topics
  const edges: ConceptEdge[] = [];
  for (let i = 0; i < topicOrder.length - 1; i++) {
    edges.push({ from: topicOrder[i], to: topicOrder[i + 1] });
  }

  // Determine traversed topics (any question for that topic attempted)
  const traversed = new Set<string>();
  topicOrder.forEach((topic) => {
    const indices = topicQuestionMap.get(topic) || [];
    if (indices.some((idx) => qData[idx]?.attempted)) {
      traversed.add(topic);
    }
  });

  // Current topic
  const currentTopic = questions[currentIndex]?.topic || `Q${currentIndex + 1}`;

  // SVG dimensions based on grid — H reserves space for the 2-line label under
  // the bottom row so it never clips.
  const totalRows = Math.ceil(topicOrder.length / COLS);
  const W = PAD_X * 2 + (COLS - 1) * COL_GAP;
  const H = PAD_Y + Math.max(0, totalRows - 1) * ROW_GAP
    + NODE_R + LABEL_GAP + 2 * LABEL_LH + 14;

  const coveredCount = traversed.size;
  const totalTopics = topicOrder.length;

  if (totalTopics === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        style={{ fontFamily: 'Inter, system-ui, sans-serif' }}
      >
        <defs>
          <marker id="edge-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L0,6 L6,3 z" fill="#D4C9B0" />
          </marker>
          <marker id="edge-arrow-active" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L0,6 L6,3 z" fill="#9B7530" />
          </marker>
        </defs>

        {/* Edges */}
        {edges.map((edge, i) => {
          const fromNode = nodes.find((n) => n.id === edge.from);
          const toNode = nodes.find((n) => n.id === edge.to);
          if (!fromNode || !toNode) return null;

          const active = traversed.has(edge.from) && traversed.has(edge.to);

          // Shorten line to avoid overlapping circles
          const dx = toNode.x - fromNode.x;
          const dy = toNode.y - fromNode.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const offsetRatio = NODE_R / dist;
          const x1 = fromNode.x + dx * offsetRatio;
          const y1 = fromNode.y + dy * offsetRatio;
          const x2 = toNode.x - dx * offsetRatio;
          const y2 = toNode.y - dy * offsetRatio;

          return (
            <line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={active ? '#9B7530' : '#D4C9B0'}
              strokeWidth={active ? 2 : 1.5}
              markerEnd={active ? 'url(#edge-arrow-active)' : 'url(#edge-arrow)'}
              style={{ transition: 'stroke 0.4s' }}
            />
          );
        })}

        {/* Nodes */}
        {nodes.map((n) => {
          const isTraversed = traversed.has(n.id);
          const isCurrent = n.id === currentTopic;

          let fill = '#F5F0E8'; // gray-100
          let stroke = '#D4C9B0'; // gray-300
          let textFill = '#6B6355'; // gray-500
          let strokeWidth = 1.5;

          if (isTraversed) {
            fill = '#EDE5D0'; // blue-100
            stroke = '#9B7530'; // blue-600
            textFill = '#1B2A4A'; // blue-800
            strokeWidth = 2;
          }
          if (isCurrent) {
            fill = isTraversed ? '#EAD9AE' : '#F5E6C0'; // blue-200 or amber-100
            stroke = isTraversed ? '#9B7530' : '#C4933F'; // blue-600 or amber-500
            strokeWidth = 2.5;
          }

          // Label sits BELOW the node, wrapped to ≤2 lines so full concept names read.
          const labelLines = wrapConceptLabel(n.label);

          return (
            <g key={n.id}>
              {isCurrent && (
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={NODE_R + 4}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1}
                  opacity={0.4}
                />
              )}
              <circle
                cx={n.x}
                cy={n.y}
                r={NODE_R}
                fill={fill}
                stroke={stroke}
                strokeWidth={strokeWidth}
                style={{ transition: 'all 0.4s' }}
              />
              <text
                x={n.x}
                y={n.y + NODE_R + LABEL_GAP}
                textAnchor="middle"
                fontSize={LABEL_FS}
                fontWeight={isCurrent ? 700 : 600}
                fill={textFill}
                style={{ transition: 'fill 0.4s', userSelect: 'none' }}
              >
                {labelLines.map((ln, li) => (
                  <tspan key={li} x={n.x} dy={li === 0 ? 0 : LABEL_LH}>
                    {ln}
                  </tspan>
                ))}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Coverage progress bar */}
      <div className="px-1">
        <div className="flex justify-between text-xs mb-1">
          <span className="text-muted font-semibold uppercase tracking-wide text-[10px]">
            Coverage
          </span>
          <span className="text-ink font-bold text-[10px]">
            {coveredCount}/{totalTopics} concepts
          </span>
        </div>
        <div className="w-full bg-parchment-dark rounded-full h-2 overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-success to-success rounded-full transition-all duration-500"
            style={{ width: `${(coveredCount / Math.max(totalTopics, 1)) * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}

// ── Main Component ───────────────────────────────────────────────────────────

// Make text speakable before sending it to TTS: convert math/greek symbols to
// their spoken words, and strip formatting punctuation (markdown, brackets,
// slashes) the voice would otherwise read aloud or garble. Sentence punctuation
// (. , ; : ? !) and apostrophes are kept so pacing and contractions survive.
const GREEK: Record<string, string> = {
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'Δ': 'delta',
  'ε': 'epsilon', 'θ': 'theta', 'κ': 'kappa', 'λ': 'lambda', 'μ': 'mu',
  'ν': 'nu', 'ξ': 'xi', 'π': 'pi', 'ρ': 'rho', 'σ': 'sigma', 'τ': 'tau',
  'φ': 'phi', 'χ': 'chi', 'ψ': 'psi', 'ω': 'omega', 'Ω': 'omega',
  'Σ': 'sum of', 'Π': 'product of',
};
const OPS: Array<[RegExp, string]> = [
  [/²/g, ' squared '], [/³/g, ' cubed '],
  [/½/g, ' one half '], [/¼/g, ' one quarter '], [/¾/g, ' three quarters '],
  [/≤/g, ' less than or equal to '], [/≥/g, ' greater than or equal to '],
  [/≠/g, ' not equal to '], [/≈/g, ' approximately '], [/≡/g, ' equivalent to '],
  [/±/g, ' plus or minus '], [/×/g, ' times '], [/÷/g, ' divided by '],
  [/√/g, ' square root of '], [/∞/g, ' infinity '], [/∑/g, ' sum of '],
  [/∏/g, ' product of '], [/∫/g, ' integral of '], [/∂/g, ' partial '],
  [/∇/g, ' gradient '], [/∈/g, ' in '], [/∉/g, ' not in '],
  [/∀/g, ' for all '], [/∃/g, ' there exists '], [/∝/g, ' proportional to '],
  [/⇒/g, ' implies '], [/↔/g, ' if and only if '], [/→/g, ' to '],
  [/[·∙•]/g, ' times '], [/°/g, ' degrees '], [/%/g, ' percent '],
  [/&/g, ' and '], [/=/g, ' equals '], [/\^/g, ' to the power of '],
  [/</g, ' less than '], [/>/g, ' greater than '],
];
function speechFriendly(raw: string): string {
  if (!raw) return '';
  let t = raw;
  for (const [sym, word] of Object.entries(GREEK)) t = t.split(sym).join(` ${word} `);
  for (const [re, word] of OPS) t = t.replace(re, word);
  // Strip formatting punctuation the voice would read: markdown, brackets, slashes.
  t = t.replace(/[*_`~#|{}()[\]\\/"]/g, ' ');
  // Tidy spaces around kept sentence punctuation, then collapse whitespace.
  t = t.replace(/\s+([,.;:?!])/g, '$1').replace(/\s+/g, ' ').trim();
  return t;
}

export default function TakeExam(props: { assignmentId?: string; preview?: boolean; demoToken?: string; onExit?: () => void } = {}) {
  const params = useParams<{ assignmentId: string }>();
  const assignmentId = props.assignmentId ?? params.assignmentId;
  const preview = !!props.preview;
  const demoToken = props.demoToken;
  const isDemo = !!demoToken;
  const navigate = useNavigate();
  // Leaving the exam. An embedded host (the professor's dry-run overlay) owns the
  // exit: routing a professor to /student/* bounces them to /login and strands
  // the dry-run draft, so hand control back via onExit whenever it's provided.
  const leaveExam = () => {
    if (props.onExit) props.onExit();
    else navigate('/student/dashboard');
  };

  // Session state
  const [phase, setPhase] = useState<Phase>('loading');
  // Hybrid eval mode scores EDS asynchronously, so an answer can return before its
  // score lands. True while we're polling for the background score (gauge shows
  // "Scoring…" instead of a misleading 0).
  const [edsPending, setEdsPending] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [current, setCurrent] = useState(0);
  const [qData, setQData] = useState<QuestionState[]>([]);
  const [draft, setDraft] = useState('');
  // P-Q execution model: the student's typed final numeric answer (only shown when the
  // assignment weights execution and the question has a verified expected answer).
  const [finalAnswer, setFinalAnswer] = useState('');
  // Live knowledge graph (demo): accumulates the concept nodes + causal edges the
  // answers are measured against, and which the student has demonstrated — the
  // "watch it think" panel. Fed by each answer's `graph` payload.
  const [graphNodes, setGraphNodes] = useState<string[]>([]);
  const [graphEdges, setGraphEdges] = useState<{ src: string; dst: string }[]>([]);
  const [litNodes, setLitNodes] = useState<string[]>([]);
  const [litEdges, setLitEdges] = useState<string[]>([]);
  const [showTranscript, setShowTranscript] = useState(false);
  const [error, setError] = useState('');

  // Readiness screen: metadata + pre-flight checks. The exam session and the
  // clock do not start until the student clicks Start Exam (see beginExam).
  const [meta, setMeta] = useState<AssignmentMeta | null>(null);
  const [micStatus, setMicStatus] = useState<'idle' | 'checking' | 'ok' | 'denied' | 'unsupported'>('idle');
  const [starting, setStarting] = useState(false);
  // Practice tests are untimed by default; the student can opt into the timer.
  const [practiceTimed, setPracticeTimed] = useState(false);

  // Timer state
  const [startTime, setStartTime] = useState<number | null>(null);
  const [durationMinutes, setDurationMinutes] = useState<number | null>(null);
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Voice: TTS (ElevenLabs proxy) speaks questions/probes; ASR (Web Speech API) dictates answers.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void; start: () => void } | null>(null);
  // Phase B — per-answer audio capture (authenticated exams only, never demo).
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const spokenRef = useRef<string>('');
  // Org "text-first render" flag (from assignment meta): true = show probe immediately +
  // play TTS async; false = reveal probe text together with the audio. Kept in a ref so
  // the answer-mutation callback reads the current value.
  const textFirstRef = useRef<boolean>(true);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [ttsOn, setTtsOn] = useState(true);
  // Honest audio/mic states: whether spoken questions are actually available,
  // and a non-destructive inline notice for mic problems (never the full error
  // screen — a mic hiccup must not blow away an in-progress exam).
  const [ttsAvailable, setTtsAvailable] = useState(true);
  const [micNotice, setMicNotice] = useState<string | null>(null);

  // Case context: the source document(s) this exam is drawn from, kept viewable
  // throughout so the student can always re-read the case while answering.
  const [caseMaterials, setCaseMaterials] = useState<CaseMaterial[]>([]);
  const [caseViewIdx, setCaseViewIdx] = useState<number | null>(null);

  useEffect(() => {
    if (!assignmentId) return;
    let cancelled = false;
    (isDemo ? demoCase(demoToken!) : getAssignmentCase(assignmentId))
      .then((mats) => { if (!cancelled) setCaseMaterials(mats); })
      .catch(() => { if (!cancelled) setCaseMaterials([]); });
    return () => { cancelled = true; };
  }, [assignmentId]);

  // Fetch TTS audio without playing it (so callers can control when playback starts —
  // e.g. reveal-with-audio mode). Returns null when TTS is off/unavailable/errors.
  const fetchTTS = useCallback(async (text: string): Promise<HTMLAudioElement | null> => {
    const spoken = speechFriendly(text);
    if (!ttsOn || !spoken) return null;
    if (isDemo) {
      const a = await demoTts(demoToken!, spoken);
      setTtsAvailable(!!a);
      return a;
    }
    try {
      const token = localStorage.getItem('token');
      const resp = await fetch(`${API_BASE_URL}/api/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ text: spoken }),
      });
      if (!resp.ok) {
        // 503 = TTS not configured server-side. Make it honest instead of silent:
        // flag audio as unavailable so the UI stops implying questions are spoken.
        if (resp.status === 503) setTtsAvailable(false);
        return null;
      }
      setTtsAvailable(true);
      return new Audio(URL.createObjectURL(await resp.blob()));
    } catch { return null; /* network / unsupported -> silent */ }
  }, [ttsOn]);

  const playAudio = useCallback((audio: HTMLAudioElement | null) => {
    if (!audio) return;
    audioRef.current?.pause();
    audioRef.current = audio;
    audio.play().catch(() => { /* autoplay may be blocked until a gesture */ });
  }, []);

  const speak = useCallback(async (text: string) => {
    playAudio(await fetchTTS(text));
  }, [fetchTTS, playAudio]);

  // Fully stop dictation. Called on toggle-off, on submit, and on question
  // change so one answer's speech never bleeds into the next (issue: spillover).
  const stopMic = useCallback(() => {
    const rec = recognitionRef.current as any;
    recognitionRef.current = null;
    // Detach ALL callbacks before stopping: the Web Speech API flushes a final
    // onresult asynchronously after stop(), which would otherwise re-write the
    // (already-cleared) draft with the just-submitted answer — the box "not
    // refreshing" at end of turn. onerror is dropped for the same reason.
    if (rec) { try { rec.onresult = null; rec.onerror = null; rec.onend = null; rec.stop(); } catch { /* already stopped */ } }
    setListening(false);
    setSpeaking(false);
  }, []);

  // Start capturing the answer audio alongside dictation (best-effort). Never in
  // the demo (it states "nothing is saved"); silently no-ops if unsupported.
  const startRecording = useCallback(async () => {
    if (isDemo || typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStreamRef.current = stream;
      audioChunksRef.current = [];
      const mr = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data); };
      mediaRecorderRef.current = mr;
      mr.start();
    } catch { /* mic denied / unsupported — answer still works via text */ }
  }, [isDemo]);

  // Stop the recorder and resolve the assembled clip (or null if none).
  const stopRecordingAndGetBlob = useCallback((): Promise<Blob | null> => {
    const mr = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    const stream = audioStreamRef.current;
    audioStreamRef.current = null;
    const cleanup = () => { try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* noop */ } };
    if (!mr || mr.state === 'inactive') { cleanup(); return Promise.resolve(null); }
    return new Promise((resolve) => {
      mr.onstop = () => {
        const chunks = audioChunksRef.current; audioChunksRef.current = [];
        cleanup();
        resolve(chunks.length ? new Blob(chunks, { type: 'audio/webm' }) : null);
      };
      try { mr.stop(); } catch { cleanup(); resolve(null); }
    });
  }, []);

  // Hard-stop the examiner's question audio (not paused — it won't resume).
  // Called on submit, exit, retake, and unmount so a question's TTS never keeps
  // playing after the student has left that question (issue S-E-4.5).
  const stopSpeech = useCallback(() => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
  }, []);

  // Leaving the exam (navigating away / component unmount) must also silence any
  // in-flight question audio — otherwise the examiner keeps talking on the next page.
  useEffect(() => () => { if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; } }, []);

  const toggleMic = () => {
    const SR = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any });
    const Ctor = SR.SpeechRecognition || SR.webkitSpeechRecognition;
    if (!Ctor) { setMicNotice("Voice input isn't supported in this browser — try Chrome, Edge, or Safari. You can type your answer instead."); return; }
    if (listening) { stopMic(); return; }
    // Student is taking the floor: cancel any question audio outright (not paused —
    // it won't resume), so the examiner's voice doesn't talk over the answer.
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    void startRecording();   // capture the spoken answer (non-demo, best-effort)
    const rec: any = new Ctor();
    rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true;
    // Anchor dictation to whatever is in the box *now*; a fresh recognizer per
    // answer means a stale transcript can't carry over into a new question.
    let base = draft;
    rec.onresult = (e: any) => {
      let interim = '', finalT = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalT += t; else interim += t;
      }
      if (finalT) base = (base ? base + ' ' : '') + finalT.trim();
      setDraft((base + (interim ? ' ' + interim : '')).trim());
    };
    rec.onspeechstart = () => setSpeaking(true);
    rec.onspeechend = () => setSpeaking(false);
    rec.onend = () => { setListening(false); setSpeaking(false); };
    rec.onerror = (e: any) => {
      setListening(false); setSpeaking(false);
      const code = e?.error;
      const msg =
        code === 'not-allowed' || code === 'service-not-allowed'
          ? 'Microphone access is blocked. Allow it in your browser settings, or type your answer.'
          : code === 'audio-capture' ? 'No microphone was found. You can type your answer instead.'
          : code === 'network' ? 'Voice input hit a network problem. You can type your answer instead.'
          : code === 'no-speech' ? "Didn't catch any speech — try again, or type your answer."
          : null;
      if (msg) setMicNotice(msg);
    };
    recognitionRef.current = rec;
    try {
      rec.start();
      setMicNotice(null);
      setListening(true);
    } catch {
      setMicNotice('Could not start the microphone. You can type your answer instead.');
    }
  };

  // Prevent two-tab desync via BroadcastChannel
  useEffect(() => {
    if (!assignmentId) return;
    const channel = new BroadcastChannel(`exam_${assignmentId}`);
    channel.postMessage('open');
    channel.onmessage = () => {
      // Type-neutral: the metadata that names the task type hasn't loaded yet here.
      setError('This session is already open in another tab. Please close one to avoid data loss.');
    };
    return () => channel.close();
  }, [assignmentId]);

  // Derived
  const N = questions.length;
  const cur = qData[current];
  // P-Q: quantitative questions show the optional math input pad (type a formula or
  // insert symbols; the student may still just speak the setup).
  const isQuant = questions[current]?.modality === 'quantitative';
  // Show the typed Final-answer field only when the assignment weights execution AND this
  // question carries a verified expected answer (P-Q execution model).
  const showFinalAnswer = !isDemo && isQuant
    && (meta?.execution_weight ?? 0) > 0 && !!questions[current]?.has_execution;
  const insertMath = (token: string) => {
    const ta = textareaRef.current;
    const start = ta ? ta.selectionStart : draft.length;
    const end = ta ? ta.selectionEnd : draft.length;
    const { value, caret } = insertToken(draft, start, end, token);
    setDraft(value);
    requestAnimationFrame(() => {
      if (ta) { ta.focus(); ta.setSelectionRange(caret, caret); }
    });
  };
  const assignmentType = meta?.assignment_type || 'assignment';
  const maxTurns = meta?.max_turns && meta.max_turns >= 1 ? meta.max_turns : DEFAULT_MAX_TURNS;
  const isPractice = assignmentType === 'practice';
  // Human label for the task type, surfaced on every screen and button so a student
  // always knows whether this is a practice test, assignment, or exam (S-E-2.1/3.1/4.x).
  const typeLabel = typeNoun(assignmentType);
  const typeLower = typeNounLower(assignmentType);
  // On a graded item the in-app EDS and the evaluator's remarks are drafts, not a
  // mark: they stay hidden until the professor releases a grade, so this screen
  // matches the Results page. Practice is exempt, and a professor preview sees all.
  // Demo speaking tests are a pure spoken experience: no EDS numbers, no concept
  // map, no text box (see the render gates below). Practice/preview keep them.
  const showDraftScores = (isPractice || preview) && !isDemo;
  // Lockdown (browser-level deterrents): graded, authenticated attempts only —
  // never practice, professor preview, or demo. A browser can't stop a second
  // device; this makes the copy-paste-to-another-tab route inconvenient and visible.
  const lockdown = !preview && !isDemo && !isPractice;
  // Attempts left after the current one is counted (meta is refreshed on submit).
  // Demo links keep their old behaviour (practice retake; the link caps attempts).
  const attemptsLeft = meta?.max_attempts != null && meta?.attempts_used != null
    ? Math.max(0, meta.max_attempts - meta.attempts_used) : null;
  const canRetake = isDemo ? isPractice : (!preview && (attemptsLeft ?? 0) > 0);

  // Auto-speak the latest examiner line (question or probe) as it appears.
  useEffect(() => {
    if (phase !== 'taking' || !cur) return;
    const evals = cur.turns.filter((t) => t.role === 'evaluator');
    const last = evals[evals.length - 1]?.text;
    if (last && last !== spokenRef.current) {
      spokenRef.current = last;
      speak(last);
    }
  }, [cur, phase, speak]);

  const attemptedQuestions = qData.filter(q => q.attempted);
  const edsScore = attemptedQuestions.length > 0
    ? Math.round((attemptedQuestions.reduce((s, q) => s + q.score, 0) / attemptedQuestions.length) * 100)
    : 0;
  const attemptedCount = qData.filter((q) => q.attempted).length;

  // ── Initialize exam session (with persistence restore) ─────────────────────

  useEffect(() => {
    if (!assignmentId) return;

    let cancelled = false;
    (async () => {
      try {
        // Load metadata up front (both resume and fresh paths need it — e.g. to
        // know whether this is a practice test, which changes the copy + retake).
        let meta: AssignmentMeta;
        if (isDemo) {
          const dm = await demoMeta(demoToken!);
          if (dm.status && dm.status !== 'ok') throw new Error(dm.message || 'This demo link is not available.');
          meta = { duration_minutes: null, question_count: dm.question_count,
                   assignment_type: 'practice', text_first: dm.text_first };
        } else {
          meta = await fetchAssignmentMeta(assignmentId);
        }
        if (cancelled) return;
        setMeta(meta);
        textFirstRef.current = meta.text_first;

        // Check for saved state first — never resume/load in preview or demo (start fresh).
        if (!preview && !isDemo) {
          const saved = loadExamState(assignmentId);
          if (saved) {
            // Verify session is still valid server-side
            try {
              const status = await getSessionStatus(saved.sessionId);
              if (status.status === 'completed') {
                clearExamState(assignmentId);
                // Fall through to start fresh
              } else {
                if (cancelled) return;
                setSessionId(saved.sessionId);
                setQuestions(saved.questions);
                setQData(saved.qData);
                setCurrent(saved.current);
                setStartTime(saved.startTime);
                setDurationMinutes(saved.durationMinutes);
                setPhase('taking');
                return;
              }
            } catch {
              // Session check failed (network error, 404, etc) - discard saved state
              clearExamState(assignmentId);
            }
          }
        }

        // Fresh start: show the readiness screen. The session (and the countdown)
        // start when the student clicks the Start button — see beginExam — so
        // nobody is dropped into a live clock cold.
        if (cancelled) return;
        setDurationMinutes(meta.duration_minutes);
        setPhase('ready');
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load this task');
      }
    })();

    return () => { cancelled = true; };
  }, [assignmentId, preview]);

  // Start the exam for real: create the session, seed questions, and start the
  // clock (startTime = now). Only called from the readiness screen's Start button.
  const beginExam = useCallback(async () => {
    if (!assignmentId || starting) return;
    // Must be requested inside the Start click (user gesture), before any await.
    const fsRequest = lockdown && document.fullscreenEnabled && !document.fullscreenElement
      ? document.documentElement.requestFullscreen().catch(() => {})
      : null;
    setStarting(true);
    setError('');
    try {
      const res = isDemo ? await demoStart(demoToken!) : await startExamSession(assignmentId);
      const demoErr = res as { status?: string; message?: string };
      if (demoErr.status && demoErr.status !== 'ok') {
        setError(demoErr.message || 'This demo is no longer available.');
        setStarting(false);
        return;
      }
      const now = Date.now();
      // Practice with the timer opted out → untimed (null disables the countdown,
      // auto-submit, and all timer-expiry gates). Graded work stays timed.
      const dur = isPractice && !practiceTimed ? null : (meta?.duration_minutes ?? durationMinutes);
      const initialQData = res.questions.map((q, i) => ({
        turns: [{ role: 'evaluator' as const, text: `Question ${i + 1}. ${q.text}` }],
        attempts: 0,
        attempted: false,
        done: false,
        score: 0,
        edsComponents: null,
        feedback: '',
        alternateUsed: !!q.alternate_used,
      }));
      // Cross-device resume (S-C-3.1): the backend returns the SAME active session
      // if one is already in progress. Rehydrate answered turns from the server so a
      // student resuming on another device picks up at the last prompt with nothing
      // lost — localStorage (per-device) is no longer the only resume path.
      let qd = initialQData;
      let startCurrent = 0;
      if (!preview && !isDemo) {
        try {
          const status = await getSessionStatus(res.session_id);
          const answered = new Set(status.turns.filter((t) => t.answered).map((t) => t.index));
          if (answered.size > 0) {
            qd = initialQData.map((d, i) => answered.has(i)
              ? { ...d, attempts: 1, attempted: true, done: true,
                  feedback: 'Answered earlier — your response was saved.' }
              : d);
            startCurrent = Math.min(status.current_turn ?? 0, initialQData.length - 1);
          }
        } catch { /* no prior progress reachable — start fresh */ }
      }
      setSessionId(res.session_id);
      setQuestions(res.questions);
      setQData(qd);
      setCurrent(startCurrent);
      setGraphNodes([]); setGraphEdges([]); setLitNodes([]); setLitEdges([]);
      setStartTime(now);
      setDurationMinutes(dur);
      if (fsRequest) await fsRequest;   // settle fullscreen before the lockdown gate checks it
      setPhase('taking');
      if (!preview && !isDemo) saveExamState(assignmentId, {
        version: EXAM_STATE_VERSION,
        sessionId: res.session_id,
        questions: res.questions,
        qData: qd,
        current: startCurrent,
        startTime: now,
        durationMinutes: dur,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to start this ${typeNounLower(meta?.assignment_type)}`);
    } finally {
      setStarting(false);
    }
  }, [assignmentId, starting, meta, durationMinutes, isPractice, practiceTimed, preview, lockdown]);

  // Pre-flight mic permission check on the readiness screen. Requests audio, then
  // immediately releases the stream — we only want to surface permission state so
  // a blocked mic is visible up front instead of failing silently mid-exam.
  const checkMic = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setMicStatus('unsupported'); return; }
    setMicStatus('checking');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMicStatus('ok');
    } catch {
      setMicStatus('denied');
    }
  }, []);

  // Practice tests are ungraded and retryable — reset back to the readiness
  // screen so Start Exam spins up a brand-new session. The old completed session
  // no longer blocks it (the active-session unique guard is partial).
  const retake = useCallback(() => {
    stopSpeech();
    if (assignmentId && !preview) clearExamState(assignmentId);
    setSessionId(null);
    setQuestions([]);
    setQData([]);
    setGraphNodes([]); setGraphEdges([]); setLitNodes([]); setLitEdges([]);
    setCurrent(0);
    setDraft('');
    setStartTime(null);
    setSecondsRemaining(null);
    setError('');
    setMicNotice(null);
    spokenRef.current = '';
    setPhase('ready');
  }, [assignmentId, stopSpeech, preview]);

  // ── Persist state on meaningful changes ─────────────────────────────────────

  const [persistWarning, setPersistWarning] = useState(false);

  useEffect(() => {
    if (preview || isDemo || !assignmentId || !sessionId || phase !== 'taking') return;
    const ok = saveExamState(assignmentId, {
      version: EXAM_STATE_VERSION,
      sessionId,
      questions,
      qData,
      current,
      startTime: startTime ?? Date.now(),
      durationMinutes,
    });
    if (!ok) setPersistWarning(true);
  }, [assignmentId, sessionId, questions, qData, current, phase, startTime, durationMinutes, preview]);

  // When the student leaves the exam tab and comes back, we block the exam behind
  // a notice until they acknowledge (S-C-4.1). awayCountRef tracks how many times.
  const [showAwayNotice, setShowAwayNotice] = useState(false);
  const awayCountRef = useRef(0);
  // Recording-consent gate on the first screen (S-E-2.1): the student must
  // acknowledge the disclosure before the check can start.
  const [consented, setConsented] = useState(false);

  // ── Exam integrity logging (detect-and-flag) ───────────────────────────────
  // Authenticated exams only, during the attempt: report tab switches, window
  // blur, paste/copy, context-menu, fullscreen-exit, and off-portal navigation so
  // the professor can see them in GradeView. Detection only — a browser can't stop
  // other apps — and non-punitive. Each event type is throttled so a flurry counts
  // once. On returning from a tab-switch we also notify the student and block the
  // exam behind an overlay until they acknowledge (S-C-4.1).
  useEffect(() => {
    if (preview || isDemo || !sessionId || phase !== 'taking') return;
    const last: Record<string, number> = {};
    const report = (event: IntegrityEvent, detail?: string) => {
      const now = Date.now();
      if (last[event] && now - last[event] < 2000) return;   // throttle per type
      last[event] = now;
      void recordIntegrityEvent(sessionId, event, detail).catch(() => {});
    };
    let wasHidden = false;
    const onVis = () => {
      if (document.hidden) {
        wasHidden = true;
        report('tab_hidden');
      } else if (wasHidden) {
        wasHidden = false;
        awayCountRef.current += 1;
        setShowAwayNotice(true);   // block the exam on return until acknowledged
      }
    };
    const onBlur = () => report('window_blur');
    const onPaste = () => report('paste');
    const onCopy = () => report('copy');
    const onCtx = () => report('context_menu');
    const onFs = () => { if (!document.fullscreenElement) report('fullscreen_exit'); };
    // Off-portal navigation: capture clicks on links that leave this origin and log
    // the destination where the browser exposes it (S-C-4.2).
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      try {
        const url = new URL(a.href, window.location.href);
        if (url.origin !== window.location.origin) report('navigate_away', url.href);
      } catch { /* non-URL href — ignore */ }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', onBlur);
    document.addEventListener('paste', onPaste);
    document.addEventListener('copy', onCopy);
    document.addEventListener('contextmenu', onCtx);
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('contextmenu', onCtx);
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('click', onClick, true);
    };
  }, [preview, isDemo, sessionId, phase]);

  // ── Lockdown mode (prevent, on top of the detect-and-flag above) ───────────
  // During a graded attempt: block copy/cut/paste/context-menu/drag-drop, keep the
  // exam fullscreen, and cover the exam with a blocking overlay whenever the
  // student leaves the tab or exits fullscreen. The clock keeps running (pausing
  // would reward leaving). Window `blur` is deliberately NOT a trigger — it also
  // fires when focus moves into an embedded case viewer or a mic permission prompt.
  const [lockViolation, setLockViolation] = useState<null | 'tab' | 'fullscreen'>(null);
  const [lockViolations, setLockViolations] = useState(0);
  const fsSupported = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  const enterFullscreen = useCallback(async () => {
    if (!fsSupported || document.fullscreenElement) return;
    try { await document.documentElement.requestFullscreen(); } catch { /* user/browser refused */ }
  }, [fsSupported]);

  useEffect(() => {
    if (!lockdown || phase !== 'taking') { setLockViolation(null); return; }
    // Resumed after a refresh (or fullscreen was refused) → gate until fullscreen.
    if (fsSupported && !document.fullscreenElement) setLockViolation('fullscreen');
    const flag = (kind: 'tab' | 'fullscreen') => {
      setLockViolation(kind);
      setLockViolations(n => n + 1);
    };
    const block = (e: Event) => e.preventDefault();
    const onVis = () => { if (document.hidden) flag('tab'); };
    const onFs = () => { if (fsSupported && !document.fullscreenElement) flag('fullscreen'); };
    const blocked = ['copy', 'cut', 'paste', 'contextmenu', 'drop', 'dragstart'] as const;
    blocked.forEach(t => document.addEventListener(t, block));
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      blocked.forEach(t => document.removeEventListener(t, block));
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, [lockdown, phase, fsSupported]);

  // Leave fullscreen once the attempt is over.
  useEffect(() => {
    if (lockdown && (phase === 'review' || phase === 'done') && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [lockdown, phase]);

  const returnToExam = useCallback(async () => {
    await enterFullscreen();
    if (!fsSupported || document.fullscreenElement) setLockViolation(null);
  }, [enterFullscreen, fsSupported]);

  // ── Countdown timer ────────────────────────────────────────────────────────

  useEffect(() => {
    if (startTime === null || durationMinutes === null || phase !== 'taking') {
      setSecondsRemaining(null);
      return;
    }

    const totalMs = durationMinutes * 60 * 1000;

    function tick() {
      const elapsed = Date.now() - startTime!;
      const remaining = Math.max(0, Math.ceil((totalMs - elapsed) / 1000));
      setSecondsRemaining(remaining);
      return remaining;
    }

    // Initial calculation
    if (tick() === 0) return;

    timerRef.current = setInterval(() => {
      const remaining = tick();
      if (remaining <= 0) {
        if (timerRef.current) clearInterval(timerRef.current);
      }
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [startTime, durationMinutes, phase]);

  // ── Auto-submit when timer expires ─────────────────────────────────────────

  const autoSubmitTriggeredRef = useRef(false);
  useEffect(() => {
    if (secondsRemaining === 0 && phase === 'taking' && !autoSubmitTriggeredRef.current) {
      autoSubmitTriggeredRef.current = true;
      setPhase('review');
    }
  }, [secondsRemaining, phase]);

  const timerExpired = durationMinutes !== null && secondsRemaining === 0;

  // ── Scroll to bottom of chat ───────────────────────────────────────────────

  const scrollBottom = useCallback(() => {
    setTimeout(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }, 60);
  }, []);

  // ── Focus textarea on question change ──────────────────────────────────────

  useEffect(() => {
    if (phase === 'taking' && textareaRef.current && cur && !cur.done) {
      textareaRef.current.focus();
    }
  }, [current, phase, cur?.done]);

  // ── Live EDS poll (hybrid mode) ────────────────────────────────────────────
  // In hybrid eval mode the real EDS is computed by a background worker a beat after
  // the answer returns, so the answer response carries eds_pending (no score yet).
  // Poll the session's per-question EDS and lift the gauge once the score lands.
  const pollEds = useCallback((attempt = 0) => {
    if (!sessionId || isDemo) return;
    getSessionEds(sessionId)
      .then((res) => {
        let anyPending = false;
        setQData((prev) => prev.map((q, idx) => {
          const row = res.questions.find((r) => r.question_index === idx);
          if (!row) return q;
          if (row.pending) anyPending = true;
          // Async EDS only ever adds coverage — never let it lower a score already shown.
          return { ...q, score: Math.max(q.score, row.eds), edsComponents: row.components ?? q.edsComponents };
        }));
        setEdsPending(anyPending);
        // Keep polling while anything is still being scored (~2.5s × 10 ≈ 25s ceiling).
        if (anyPending && attempt < 10) setTimeout(() => pollEds(attempt + 1), 2500);
      })
      .catch(() => { /* transient — the next answer re-polls, and submit reconciles */ });
  }, [sessionId, isDemo]);

  // ── Submit answer mutation ─────────────────────────────────────────────────

  const answerMutation = useMutation({
    mutationFn: async ({ questionIndex, text, audioKey, finalAnswer }: { questionIndex: number; text: string; audioKey?: string; finalAnswer?: string }) => {
      if (!sessionId) throw new Error('No session');
      return isDemo ? demoAnswer(demoToken!, sessionId, questionIndex, text)
                    : submitAnswer(sessionId, questionIndex, text, audioKey, finalAnswer);
    },
    onSuccess: (data: AnswerResponse, variables) => {
      const { questionIndex } = variables;

      // ── Clarifying question: the student asked the examiner to clarify, not
      //    answered. Show the clarification and keep the question OPEN — do not
      //    score, do not consume an attempt, do not advance. The student answers
      //    next. (`data.probe` carries the examiner's clarification.)
      if (data.clarify) {
        const reply = data.probe || "Sure — take it as asking you to reason through it in your own words.";
        setQData((prev) => prev.map((q, i) => i === questionIndex
          ? { ...q, turns: [...q.turns, { role: 'evaluator' as const, text: reply }] }
          : q));
        setDraft('');
        spokenRef.current = '';   // narrate the clarification
        scrollBottom();
        return;
      }

      // ── Stress fallback: the backend swapped in an easier backup question for
      //    this slot. Replace the question in place, reset its conversation, and
      //    narrate the reassurance + new question. No score is committed here.
      if (data.replacement_question) {
        replaceQuestion(questionIndex, data.replacement_question,
          data.probe || "No problem — let's try a different question.");
        return;
      }

      // ── Can't-answer: the examiner probed once, the student still couldn't
      //    answer, so it OFFERS to move on rather than drilling. Show the offer and
      //    a "move to the next question" control, but keep the question open so the
      //    student can still try once more. Not scored into advance unless the turn
      //    cap is hit. (`data.probe` carries the spoken offer.)
      if (data.offer_move_on) {
        const attempt = (qData[questionIndex]?.attempts || 0) + 1;
        const qBudget = data.max_turns ?? qData[questionIndex]?.maxTurns ?? maxTurns;
        const maxed = attempt >= qBudget;
        const reply = data.probe || 'No pressure — would you like to move on to the next question, or give it another try?';
        setQData((prev) => prev.map((q, i) => i === questionIndex ? {
          ...q,
          turns: [...q.turns, { role: 'evaluator' as const, text: reply }],
          attempts: attempt,
          attempted: true,
          done: maxed,
          offerMoveOn: !maxed,
          maxTurns: data.max_turns ?? q.maxTurns,
        } : q));
        setDraft('');
        spokenRef.current = '';   // narrate the offer
        scrollBottom();
        if (maxed && questionIndex < N - 1) setTimeout(() => goTo(questionIndex + 1), 1400);
        return;
      }

      const attempt = (qData[questionIndex]?.attempts || 0) + 1;
      // Per-question budget (P-Q-2): the backend sizes turn depth to the question's
      // complexity; fall back to the stored/assignment max until it's known.
      const qBudget = data.max_turns ?? qData[questionIndex]?.maxTurns ?? maxTurns;
      const maxed = attempt >= qBudget;
      // Advance when: the answer is adequate (the examiner only sets adequate=true
      // for clear mechanistic/causal reasoning, so a genuinely good answer stops the
      // probe loop instead of being re-asked up to maxTurns times), OR the turn cap
      // is hit, OR the backend decides the student is stuck repeating and we move on.
      const advance = maxed || data.adequate || !!data.move_on;

      // Show the student ONLY the examiner's spoken probe. `feedback` is an internal
      // grader assessment (used for scoring/professor review), never surfaced here.
      let bubble: string;
      if (advance) {
        // On a move-on, speak the examiner's actual move-on line; on the plain
        // turn cap, the neutral "recorded" acknowledgement.
        bubble = data.move_on ? (data.probe || 'Let’s move on.') : 'Answer recorded.';
      } else {
        bubble = data.probe || 'Could you say more about your reasoning?';
      }

      const commit = () => {
        setQData((prev) =>
          prev.map((q, idx) => {
            if (idx !== questionIndex) return q;
            return {
              ...q,
              turns: [...q.turns, { role: 'evaluator', text: bubble, hint: !!data.hint }],
              attempts: attempt,
              attempted: true,
              done: advance,
              score: data.eds_question ?? Math.min(1, q.score + data.eds_delta / 10),
              edsComponents: data.eds_components ?? null,
              maxTurns: data.max_turns ?? q.maxTurns,
              // Keep the latest non-empty assessment (the final answer's, once the
              // question is done). Shown on the practice done-screen, not mid-exam.
              feedback: (data.feedback || '').trim() || q.feedback,
            };
          }),
        );
        // Merge this answer's graph slice into the live map (demo only): union the
        // concept nodes/edges and mark the newly-demonstrated ones so they ignite.
        const g = (data as DemoAnswerResponse).graph;
        if (g) {
          setGraphNodes((prev) => { const s = new Set(prev); (g.nodes || []).forEach((n) => s.add(n)); return Array.from(s); });
          setGraphEdges((prev) => {
            const seen = new Set(prev.map((e) => `${e.src}|${e.dst}`));
            const add = (g.edges || []).filter((e) => !seen.has(`${e.src}|${e.dst}`));
            return add.length ? [...prev, ...add] : prev;
          });
          setLitNodes((prev) => { const s = new Set(prev); (g.nodes_detected || []).forEach((n) => s.add(n)); return Array.from(s); });
          setLitEdges((prev) => { const s = new Set(prev); (g.edges_detected || []).forEach((e) => s.add(`${e.src}|${e.dst}`)); return Array.from(s); });
        }
        scrollBottom();
        // On a stuck move-on, gently advance to the next question after the
        // examiner's line has been shown (and had a beat to narrate).
        if (data.move_on && questionIndex < N - 1) {
          setTimeout(() => goTo(questionIndex + 1), 1400);
        }
      };

      // Hybrid eval mode returns the answer before the EDS is scored — poll the
      // background score so the gauge fills in instead of sitting at 0.
      if (data.eds_pending) { setEdsPending(true); pollEds(); }

      const canTts = ttsOn && ttsAvailable;
      if (textFirstRef.current || !canTts) {
        // Text-first (or TTS unusable): show the probe immediately; the speak effect
        // narrates it once the audio arrives.
        commit();
      } else {
        // Reveal-with-audio: withhold the probe text until TTS is ready, then reveal +
        // play together. Fallbacks so the probe is never lost — reveal on error, or
        // after 2.5s if audio is slow.
        let revealed = false;
        const reveal = () => {
          if (revealed) return;
          revealed = true;
          spokenRef.current = bubble;   // stop the speak effect double-narrating
          commit();
        };
        const timer = setTimeout(reveal, 2500);
        fetchTTS(bubble)
          .then((audio) => { clearTimeout(timer); reveal(); playAudio(audio); })
          .catch(() => { clearTimeout(timer); reveal(); });
      }
    },
    onError: (err: Error) => {
      setError(err.message);
    },
  });

  // ── Handle answer submit ───────────────────────────────────────────────────

  // forcedText: used by the per-answer timer to submit on expiry (even if empty).
  const handleAnswer = useCallback((forcedText?: string) => {
    const studentText = (typeof forcedText === 'string' ? forcedText : draft).trim();
    if (!studentText || answerMutation.isPending || timerExpired) return;
    stopMic();          // end dictation so it can't spill into the next turn
    const subTurn = qData[current]?.attempts || 0;
    setDraft('');

    // Append student message immediately
    setQData((prev) =>
      prev.map((q, idx) =>
        idx === current
          ? { ...q, turns: [...q.turns, { role: 'student', text: studentText }] }
          : q,
      ),
    );
    scrollBottom();

    // Capture + upload the spoken answer (best-effort, never blocks grading),
    // then submit with the audio key so the professor can re-listen.
    void (async () => {
      let audioKey: string | undefined;
      try {
        const blob = await stopRecordingAndGetBlob();
        if (!isDemo && sessionId && blob && blob.size > 0) {
          const { upload_url, audio_key } = await getAnswerAudioUrl(sessionId, current, subTurn);
          void uploadAnswerAudio(upload_url, blob).catch(() => {}); // fire-and-forget
          audioKey = audio_key;
        }
      } catch { /* audio is best-effort; answer must still submit */ }
      answerMutation.mutate({ questionIndex: current, text: studentText, audioKey,
                              finalAnswer: showFinalAnswer ? (finalAnswer.trim() || undefined) : undefined });
      // Keep the typed number across this question's sub-turns (cleared on question
      // change) so the highest-coverage turn also carries the execution credit.
    })();
  }, [draft, current, answerMutation, scrollBottom, timerExpired, stopMic,
      qData, isDemo, sessionId, stopRecordingAndGetBlob, showFinalAnswer, finalAnswer]);

  // Clear the typed final answer when moving to a different question.
  useEffect(() => { setFinalAnswer(''); }, [current]);

  // ── Per-answer time limit (optional, professor-set; off by default) ────────
  // Each examiner turn (question or follow-up probe) gets its own countdown.
  // Deadlines are keyed per turn and kept in a ref, so navigating away and back
  // does not reset the clock. On expiry, whatever is drafted is submitted
  // (or a "no answer" marker). Never applies to demo speaking tests.
  const answerLimit = !isDemo ? (meta?.answer_time_limit_seconds ?? null) : null;
  const answerDeadlinesRef = useRef<Record<string, number>>({});
  const [answerSecondsLeft, setAnswerSecondsLeft] = useState<number | null>(null);
  const lastTurn = cur?.turns[cur.turns.length - 1];
  const awaitingAnswer = phase === 'taking' && !!cur && !cur.done && lastTurn?.role === 'evaluator'
    && !answerMutation.isPending && !timerExpired;
  const turnKey = cur ? `${current}:${cur.turns.length}` : '';
  const handleAnswerRef = useRef(handleAnswer);
  handleAnswerRef.current = handleAnswer;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    if (!answerLimit || !awaitingAnswer) { setAnswerSecondsLeft(null); return; }
    const deadlines = answerDeadlinesRef.current;
    if (!deadlines[turnKey]) deadlines[turnKey] = Date.now() + answerLimit * 1000;
    const deadline = deadlines[turnKey];
    let fired = false;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setAnswerSecondsLeft(left);
      if (left === 0 && !fired) {
        fired = true;
        const text = draftRef.current.trim() || '(No answer — time ran out)';
        handleAnswerRef.current(text);
      }
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [answerLimit, awaitingAnswer, turnKey]);

  // ── Keyboard shortcut ──────────────────────────────────────────────────────

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleAnswer();
    }
  };

  // ── Navigation ─────────────────────────────────────────────────────────────

  const goTo = (i: number) => {
    if (i < 0 || i >= N || i === current) return;
    stopMic();          // discard any in-flight dictation before switching questions
    setDraft('');
    setCurrent(i);
  };

  // Student accepted the examiner's offer to move on: close this question and go to
  // the next one (or to review, if this was the last).
  const moveToNext = () => {
    stopMic();
    setQData((prev) => prev.map((q, i) => i === current ? { ...q, done: true, offerMoveOn: false } : q));
    if (current < N - 1) goTo(current + 1); else submitExam();
  };

  // ── Submit exam ────────────────────────────────────────────────────────────

  // Swap the question at `questionIndex` in place (stress fallback or the
  // student's "Alternate question"): reset its conversation and narrate the new
  // one. Its earlier answers no longer count (the server marks them replaced).
  const replaceQuestion = (questionIndex: number, rq: { text: string; topic: string }, reassure: string) => {
    setQuestions((prev) => prev.map((q, i) =>
      i === questionIndex ? { ...q, text: rq.text, topic: rq.topic } : q));
    setQData((prev) => prev.map((q, i) => i === questionIndex ? {
      ...q,
      turns: [...q.turns,
        { role: 'evaluator' as const, text: reassure },
        { role: 'evaluator' as const, text: `Question ${questionIndex + 1}. ${rq.text}` }],
      attempts: 0, attempted: false, done: false, score: 0, edsComponents: null,
      offerMoveOn: false, feedback: '', alternateUsed: true,
    } : q));
    setDraft('');
    spokenRef.current = '';   // let the auto-speak narrate the new question
    scrollBottom();
  };

  // "Alternate question": practice tests + assignments (never exams or demo
  // links), once per question, only while that question is still open.
  const [swapping, setSwapping] = useState(false);
  const canAlternate = !isDemo && !!sessionId && phase === 'taking' && !!cur && !cur.done
    && !cur.alternateUsed && (assignmentType === 'practice' || assignmentType === 'assignment');
  const askAlternate = async () => {
    if (!sessionId || swapping) return;
    const answered = (cur?.turns || []).some((t) => t.role === 'student');
    const msg = 'Switch to a different question on the same topic?'
      + (answered ? ' Your answers to this question so far won’t count.' : '')
      + ' You can do this once per question.';
    if (!window.confirm(msg)) return;
    setSwapping(true);
    try {
      stopSpeech();
      const res = await requestAlternateQuestion(sessionId, current);
      replaceQuestion(current, res.replacement_question, res.probe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not get an alternate question. Please keep going with this one.');
    } finally {
      setSwapping(false);
    }
  };

  const submitExam = () => { stopSpeech(); stopMic(); setPhase('review'); };
  const confirmSubmit = async () => {
    stopSpeech();
    if (sessionId) {
      try { await (isDemo ? demoComplete(demoToken!, sessionId) : completeSession(sessionId)); } catch { /* best-effort */ }
    }
    if (assignmentId && !preview) clearExamState(assignmentId);
    if (timerRef.current) clearInterval(timerRef.current);
    // Refresh the attempt count so the done screen knows whether a retake is left.
    if (assignmentId && !preview && !isDemo) {
      try { setMeta(await fetchAssignmentMeta(assignmentId)); } catch { /* keep old meta */ }
    }
    // Practice/preview: reveal the transcript (which now carries per-question
    // feedback) by default, so formative feedback is seen without a hunt.
    if (showDraftScores) setShowTranscript(true);
    setPhase('done');
  };
  const backToExam = () => {
    if (timerExpired) return;
    setPhase('taking');
  };

  // ── Error state ────────────────────────────────────────────────────────────

  if (error) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center">
        <div className="text-center max-w-md">
          <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <span className="text-red-600 text-xl font-bold">!</span>
          </div>
          <h2 className="text-lg font-heading text-ink mb-2">Unable to Start {typeLabel}</h2>
          <p className="text-sm text-muted mb-4">{error}</p>
          <button
            onClick={leaveExam}
            className="px-4 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy-light"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // ── Loading state ──────────────────────────────────────────────────────────

  if (phase === 'loading') {
    return (
      <div className="min-h-[80vh] flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-8 h-8 text-gold animate-spin mx-auto mb-4" />
          <h2 className="text-xl font-heading text-ink mb-1">Preparing your {typeLower}...</h2>
          <p className="text-sm text-muted">Your questions will appear shortly</p>
        </div>
      </div>
    );
  }

  // ── Readiness screen (gates the timer — nothing is timed until Start is pressed) ──

  if (phase === 'ready') {
    const qCount = meta?.question_count ?? (questions.length || null);
    const configuredMins = meta?.duration_minutes ?? durationMinutes;
    // Practice: timer is opt-in. Everything else uses the configured limit.
    const effectiveTimed = isPractice ? practiceTimed : configuredMins != null;
    const mins = effectiveTimed ? configuredMins : null;
    return (
      <div className="min-h-[80vh] max-w-2xl mx-auto py-8 px-4">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-14 h-14 bg-gold/15 rounded-full mb-3">
            <BookOpen className="w-7 h-7 text-gold" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gold mb-1">{typeLabel}</p>
          <h1 className="text-3xl font-heading text-ink">Before you begin</h1>
          <p className="text-sm text-muted mt-1">
            The timer starts only when you press <span className="font-medium text-ink-light">Start {typeLabel}</span>.
          </p>
        </div>

        {/* Follow-up explainer (U5) — sets the expectation that each question is a
            short back-and-forth, not a one-shot answer. Brand-token styled to
            match the reskinned exam UI. */}
        <div className="flex items-start gap-2.5 bg-gold/10 border border-gold/30 rounded-xl px-4 py-3 mb-5 text-sm text-ink">
          <MessageSquare className="w-4 h-4 mt-0.5 flex-shrink-0 text-gold" />
          <span>Each question is a short conversation — the examiner may ask a few follow-up questions before moving on.</span>
        </div>

        {/* At a glance */}
        <div className="grid grid-cols-2 gap-3 mb-5">
          <div className="bg-white rounded-xl border border-border p-4 flex items-center gap-3">
            <CheckCircle className="w-5 h-5 text-gold flex-shrink-0" />
            <div>
              <p className="text-lg font-bold text-ink">{qCount ?? '—'}</p>
              <p className="text-xs text-muted">Question{qCount === 1 ? '' : 's'}</p>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-border p-4 flex items-center gap-3">
            <Clock className="w-5 h-5 text-gold flex-shrink-0" />
            <div>
              <p className="text-lg font-bold text-ink">{mins ? `${mins} min` : 'Untimed'}</p>
              <p className="text-xs text-muted">Time limit</p>
            </div>
          </div>
        </div>

        {/* Timer is optional on practice tests */}
        {isPractice && (
          <div className="bg-white rounded-xl border border-border p-4 mb-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-ink">Use a timer</p>
              <p className="text-xs text-muted">
                {configuredMins
                  ? `Optional for practice — count down from ${configuredMins} min. Off by default.`
                  : 'No time limit is set for this practice test.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={practiceTimed}
              disabled={!configuredMins}
              onClick={() => setPracticeTimed((v) => !v)}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40 ${practiceTimed ? 'bg-navy' : 'bg-border'}`}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${practiceTimed ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        )}

        {/* How it works */}
        <div className="bg-white rounded-xl border border-border p-5 mb-5">
          <h2 className="text-sm font-semibold text-muted uppercase tracking-wide mb-3">How this works</h2>
          <ul className="space-y-2 text-sm text-ink-light">
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-success mt-0.5 flex-shrink-0" /> It's oral — each question is read aloud, and the examiner may ask follow-up probes before moving on.</li>
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-success mt-0.5 flex-shrink-0" /> Type your answer in the box, or tap the microphone to dictate it — and you can edit the text before you submit.</li>
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-success mt-0.5 flex-shrink-0" /> Your progress auto-saves; if you refresh, you'll resume where you left off.</li>
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-success mt-0.5 flex-shrink-0" /> Keep this {typeLower} open in a single browser tab.</li>
            {!isDemo && meta?.answer_time_limit_seconds ? (
              <li className="flex gap-2"><Clock className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" /> <span><strong>Timed answers:</strong> you have {meta.answer_time_limit_seconds} seconds for each answer (including follow-ups). When time runs out, whatever you've said or typed is submitted.</span></li>
            ) : null}
            {lockdown && (
              <li className="flex gap-2"><ShieldAlert className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" /> <span><strong>Lockdown mode:</strong> this {typeLower} runs full-screen. Copy, paste and right-click are disabled, and leaving the window or full-screen is recorded and shown to your instructor.</span></li>
            )}
            {!isDemo && (
              <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-success mt-0.5 flex-shrink-0" /> When you answer by voice, your spoken answers are recorded so your instructor can review them. Recordings are kept for 30 days.</li>
            )}
          </ul>
        </div>

        {/* The case */}
        {caseMaterials.length > 0 && (
          <div className="bg-white rounded-xl border border-border p-5 mb-5">
            <h2 className="text-sm font-semibold text-muted uppercase tracking-wide mb-3">The case — review before you start</h2>
            <div className="space-y-2">
              {caseMaterials.map((m, i) => (
                <button
                  key={m.version_id}
                  onClick={() => setCaseViewIdx(i)}
                  className="w-full flex items-center gap-3 px-3 py-2 border border-border rounded-lg text-left hover:bg-parchment/60 transition-colors"
                >
                  <BookOpen className="w-4 h-4 text-muted flex-shrink-0" />
                  <span className="text-sm text-ink flex-1 min-w-0 truncate">{m.file_name}</span>
                  <span className="text-xs text-gold flex-shrink-0">View</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Audio check */}
        <div className="bg-white rounded-xl border border-border p-5 mb-5">
          <h2 className="text-sm font-semibold text-muted uppercase tracking-wide mb-3">Audio check</h2>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={checkMic}
              disabled={micStatus === 'checking'}
              className="inline-flex items-center gap-2 px-3 py-2 border border-border rounded-lg text-sm font-medium text-ink-light hover:bg-parchment/60 disabled:opacity-50 transition-colors"
            >
              {micStatus === 'checking' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
              Check microphone
            </button>
            {micStatus === 'ok' && (
              <span className="text-sm text-success inline-flex items-center gap-1"><CheckCircle className="w-4 h-4" /> Microphone ready</span>
            )}
            {micStatus === 'denied' && (
              <span className="text-sm text-amber-600">Mic blocked — you can still answer by typing.</span>
            )}
            {micStatus === 'unsupported' && (
              <span className="text-sm text-amber-600">Mic isn't available here — you can type your answers.</span>
            )}
          </div>
          <p className="text-xs text-muted mt-2 inline-flex items-center gap-1">
            <Volume2 className="w-3.5 h-3.5 flex-shrink-0" /> Questions are read aloud when audio is available; you can always read them on screen too.
          </p>
        </div>

        {/* What to expect + privacy disclosure and recording consent (S-E-2.1).
            Skipped for a professor preview / demo dry-run. */}
        {!preview && !isDemo && (
        <div className="bg-white rounded-xl border border-border p-4 mb-4 text-sm text-ink-light">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted mb-2">What to expect</p>
          <ul className="space-y-1.5 list-disc pl-5">
            <li>This {typeNounLower(meta?.assignment_type)} is {isPractice ? 'practice — it is not graded' : 'part of your coursework'}; answer in your own words.</li>
            <li>It takes about {mins ? `${mins} minute${mins === 1 ? '' : 's'}` : 'as long as you need (untimed)'}, across {qCount ?? 'a few'} question{qCount === 1 ? '' : 's'}.</li>
            <li>Your instructor can see your responses, a transcript, and a mastery summary of your results (not shared with other students).</li>
            <li>If you answer by voice, your audio is recorded and transcribed. Recordings and transcripts are stored securely for your instructor to review and retained for the course; you can always type instead.</li>
          </ul>
          <label className="flex items-start gap-2 mt-3 pt-3 border-t border-border cursor-pointer">
            <input type="checkbox" checked={consented} onChange={(e) => setConsented(e.target.checked)}
                   className="mt-0.5 h-4 w-4 rounded border-border text-navy focus:ring-navy" />
            <span className="text-sm text-ink">I understand, and I consent to my voice answers being recorded and transcribed for this {typeNounLower(meta?.assignment_type)}.</span>
          </label>
        </div>
        )}

        {error && (
          <div className="p-3 mb-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>
        )}

        <button
          onClick={beginExam}
          disabled={starting || (!consented && !preview && !isDemo)}
          title={!consented && !preview && !isDemo ? 'Please acknowledge the notice above to begin' : undefined}
          className="w-full flex items-center justify-center gap-2 py-3 bg-navy text-white rounded-lg text-sm font-semibold hover:bg-navy-light disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {starting ? <><Loader2 className="w-4 h-4 animate-spin" /> Starting…</> : `Start ${typeLabel} →`}
        </button>
        <button
          onClick={leaveExam}
          className="w-full mt-2 py-2 text-sm text-muted hover:text-ink-light transition-colors"
        >
          Back to dashboard
        </button>

        {caseViewIdx !== null && caseMaterials[caseViewIdx] && (
          <DocumentViewerModal
            materialId={caseMaterials[caseViewIdx].version_id}
            fallbackName={caseMaterials[caseViewIdx].file_name}
            onClose={() => setCaseViewIdx(null)}
          />
        )}
      </div>
    );
  }

  // ── Status list (shared between review and done) ───────────────────────────

  const statusList = (
    <div className="text-left max-w-lg mx-auto mb-5">
      {qData.map((q, i) => (
        <div
          key={i}
          className="flex justify-between items-center gap-4 py-2 border-b border-border/60 text-sm"
        >
          <span className="text-ink-light truncate">
            Q{i + 1}. {questions[i]?.topic || questions[i]?.text}
          </span>
          <span
            className={`font-bold flex-shrink-0 ${
              q.attempted ? 'text-success' : 'text-muted'
            }`}
          >
            {q.attempted ? 'Answered' : 'Skipped'}
          </span>
        </div>
      ))}
    </div>
  );

  // ── Review phase ───────────────────────────────────────────────────────────

  if (phase === 'review') {
    return (
      <div className="max-w-2xl mx-auto">
        <div className="bg-white border border-border rounded-2xl p-10 text-center">
          <div className="text-4xl mb-2">&#128221;</div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gold mb-1">{typeLabel}</p>
          <h1 className="text-3xl font-heading text-ink mb-1">Ready to Submit</h1>
          <p className="text-muted text-sm mb-5">
            {attemptedCount} of {N} questions answered &middot; {N - attemptedCount} skipped.
          </p>
          {showDraftScores && (
            <div className="flex justify-center mb-6">
              <EDSGauge score={edsScore} />
            </div>
          )}
          {statusList}

          <div className={`rounded-lg p-3 max-w-lg mx-auto mb-6 text-sm ${isPractice ? 'bg-parchment-dark border border-border text-navy' : 'bg-amber-50 border border-amber-200 text-ink-light'}`}>
            {(() => {
              // attemptsLeft counts this in-progress attempt as still available.
              const after = attemptsLeft != null ? attemptsLeft - 1 : null;
              const retakeNote = isDemo || after == null ? ''
                : after > 0 ? ` You can retake it ${after} more time${after === 1 ? '' : 's'}.`
                : ' This is your last attempt.';
              return isPractice
                ? (isDemo ? 'This is a practice test — ungraded, and you can retake it as many times as you like.'
                          : `This is a practice test — ungraded.${retakeNote}`)
                : `Once you submit, your responses cannot be changed.${preview ? '' : retakeNote}`;
            })()}
          </div>

          <div className="flex gap-3 justify-center flex-wrap">
            {!timerExpired && (
              <button
                onClick={backToExam}
                className="px-4 py-2 border border-border rounded-lg text-sm font-medium text-ink-light hover:bg-parchment/60"
              >
                <ChevronLeft className="w-4 h-4 inline -mt-0.5 mr-1" />
                Back to {typeLower}
              </button>
            )}
            <button
              onClick={confirmSubmit}
              className="px-5 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy-light"
            >
              Submit {typeLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Transcript helpers (for done phase) ────────────────────────────────────

  const { meta: transcriptMeta, entries: transcript } = examTranscript(questions, qData, {
    showDraftScores, overallScore: edsScore, answered: attemptedCount,
  });

  function downloadTranscript() {
    downloadTranscriptPdf(transcriptMeta, transcript);
  }

  // ── Done phase ─────────────────────────────────────────────────────────────

  if (phase === 'done') {
    return (
      <div className="max-w-2xl mx-auto">
        <div className="bg-white border border-border rounded-2xl p-10 text-center">
          <div className="w-14 h-14 bg-success-bg rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle className="w-7 h-7 text-success" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-wide text-success mb-1">{typeLabel}</p>
          <h1 className="text-3xl font-heading text-ink mb-1">Submitted</h1>
          <p className="text-muted text-sm mb-5">
            Your responses have been recorded. {attemptedCount} of {N} questions answered.
          </p>
          {/* Submitted graded work shows no number here either — same rule as Results. */}
          {showDraftScores ? (
            <div className="flex justify-center mb-6">
              <EDSGauge score={edsScore} />
            </div>
          ) : (
            <p className="text-sm text-muted mb-6">
              Your score appears under Results once your professor releases it.
            </p>
          )}
          {statusList}

          <div className="flex gap-3 justify-center flex-wrap mb-5">
            <button
              onClick={() => setShowTranscript((s) => !s)}
              className="px-4 py-2 border border-border rounded-lg text-sm font-medium text-ink-light hover:bg-parchment/60"
            >
              {showDraftScores
                ? (showTranscript ? 'Hide Feedback & Transcript' : 'View Feedback & Transcript')
                : (showTranscript ? 'Hide Transcript' : 'View Transcript')}
            </button>
            <button
              onClick={downloadTranscript}
              className="px-4 py-2 border border-border rounded-lg text-sm font-medium text-ink-light hover:bg-parchment/60"
            >
              Download Transcript
            </button>
          </div>

          {showTranscript && (
            <div className="text-left max-w-xl mx-auto mb-6 max-h-[420px] overflow-y-auto border border-border rounded-xl p-4 bg-parchment/60">
              {transcript.map((t) => (
                <div key={t.n} className="mb-4 pb-4 border-b border-border last:border-b-0 last:mb-0 last:pb-0">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-gold mb-1">
                    Question {t.n} · {t.topic}
                  </div>
                  <div className="text-sm font-semibold text-ink mb-2 leading-relaxed">
                    {t.question}
                  </div>
                  {t.exchange.length === 0 ? (
                    <div className="text-sm text-muted italic">Skipped, no response.</div>
                  ) : (
                    t.exchange.map((e, ei) => (
                      <div key={ei} className="mb-1.5 text-sm leading-relaxed">
                        <span className={`font-bold ${e.who === 'Student' ? 'text-gold' : 'text-ink-light'}`}>
                          {e.who}:
                        </span>{' '}
                        <span className="text-ink whitespace-pre-wrap">{e.text}</span>
                      </div>
                    ))
                  )}
                  {t.feedback && (
                    <div className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-amber-700">Feedback</span>
                      <p className="text-sm text-ink leading-relaxed mt-0.5 whitespace-pre-wrap">{t.feedback}</p>
                    </div>
                  )}
                  <div className="text-xs text-muted mt-2">
                    {t.attempted ? 'Answered' : 'Skipped'}{t.score != null && ` · EDS +${t.score}`}
                  </div>
                </div>
              ))}
            </div>
          )}

          {preview ? (
            <div className="flex gap-3 justify-center mt-6">
              <button
                onClick={async () => { try { await publishAssignment(assignmentId!); props.onExit?.(); } catch (err) { setError(err instanceof Error ? err.message : 'Failed to publish assignment'); } }}
                className="px-5 py-2.5 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy-light"
              >
                Publish to Students
              </button>
              <button
                onClick={async () => { try { await discardDraft(assignmentId!); } finally { props.onExit?.(); } }}
                className="px-5 py-2.5 border border-border text-ink-light rounded-lg text-sm font-medium hover:bg-parchment/60"
              >
                Discard preview
              </button>
            </div>
          ) : (
            <div className="flex gap-3 justify-center flex-wrap">
              {canRetake && (
                <button
                  onClick={retake}
                  className="px-5 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy-light"
                >
                  Retake {typeLower}
                  {!isDemo && attemptsLeft != null && ` (${attemptsLeft} left)`}
                </button>
              )}
              <button
                onClick={leaveExam}
                className={`px-5 py-2 rounded-lg text-sm font-medium ${canRetake ? 'border border-border text-ink-light hover:bg-parchment/60' : 'bg-navy text-white hover:bg-navy-light'}`}
              >
                <ChevronLeft className="w-4 h-4 inline -mt-0.5 mr-1" />
                Back to Dashboard
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Taking phase (core exam interface) ─────────────────────────────────────

  return (
    <div className="max-w-7xl mx-auto flex flex-col min-h-[80vh]">
      {/* Lockdown-mode violation overlay (co-instructors): graded exams only. */}
      {lockViolation && (
        <div role="alertdialog" aria-modal="true" className="fixed inset-0 z-[100] bg-navy/95 flex items-center justify-center p-6">
          <div className="bg-white rounded-xl max-w-md w-full p-6 text-center shadow-xl">
            <ShieldAlert className="w-10 h-10 text-red-600 mx-auto mb-3" />
            <h2 className="text-lg font-semibold text-ink mb-2">
              {lockViolation === 'tab' ? 'You left the exam window' : 'This exam must stay full-screen'}
            </h2>
            <p className="text-sm text-ink-light mb-4">
              {lockViolations > 0
                ? <>This has been recorded and is visible to your instructor ({lockViolations} {lockViolations === 1 ? 'time' : 'times'} so far). The timer is still running.</>
                : <>Return to full-screen to continue. The timer is running.</>}
            </p>
            <button onClick={returnToExam} className="px-4 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy/90">
              Return to {typeLower}
            </button>
          </div>
        </div>
      )}
      {/* Non-punitive "you left" notice (S-C-4.1): practice only — in graded exams
          the lockdown overlay above supersedes it (!lockdown keeps them from stacking). */}
      {showAwayNotice && !lockdown && !preview && !isDemo && (
        <div className="fixed inset-0 z-50 bg-navy/80 backdrop-blur-sm flex items-center justify-center p-4"
             role="alertdialog" aria-modal="true" aria-labelledby="away-title">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6 text-center">
            <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
            <h2 id="away-title" className="text-lg font-bold text-gray-900 mb-2">You left the exam</h2>
            <p className="text-sm text-gray-600 mb-1">
              Switching away from this tab during a check is recorded for your instructor.
              Your answers are safe — please stay on this page until you finish.
            </p>
            {awayCountRef.current > 1 && (
              <p className="text-xs text-amber-700 mb-1">This has happened {awayCountRef.current} times.</p>
            )}
            <button
              onClick={() => setShowAwayNotice(false)}
              className="mt-4 inline-flex items-center justify-center px-5 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy/90">
              Return to exam
            </button>
          </div>
        </div>
      )}
      {preview && (
        <div className="flex items-center gap-2 bg-purple-50 border border-purple-200 text-purple-800 rounded-xl px-4 py-2.5 mb-3 text-sm">
          <span className="font-semibold">Preview</span>
          <span>— real grading runs, but nothing is saved for students.</span>
        </div>
      )}
      {/* Header bar */}
      <div className="bg-navy rounded-t-xl px-3 sm:px-5 py-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-white/60 text-[11px] font-semibold uppercase tracking-wide">
            {typeLabel}
          </p>
          <p className="text-white font-semibold text-base sm:text-lg truncate">
            {questions[current]?.topic || 'Assessment'}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {caseMaterials.length > 0 && (
            <button
              onClick={() => setCaseViewIdx(0)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-white/15 text-white rounded-lg text-sm font-medium hover:bg-white/25"
              title="View the case document"
            >
              <BookOpen className="w-4 h-4" /> <span className="hidden sm:inline">View Case</span>
            </button>
          )}
          {secondsRemaining !== null && (
            <div
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-mono font-bold ${
                secondsRemaining <= TIMER_CRITICAL_SECONDS
                  ? 'bg-red-500/20 text-red-100 animate-pulse'
                  : secondsRemaining <= TIMER_WARNING_SECONDS
                  ? 'bg-amber-500/20 text-amber-100'
                  : 'bg-white/10 text-white'
              }`}
            >
              <Clock className="w-4 h-4" />
              {String(Math.floor(secondsRemaining / 60)).padStart(2, '0')}:
              {String(secondsRemaining % 60).padStart(2, '0')}
            </div>
          )}
          <button
            onClick={leaveExam}
            className="px-3 py-1.5 bg-white/10 text-white rounded-lg text-sm hover:bg-white/20"
          >
            <ChevronLeft className="w-4 h-4 inline -mt-0.5" /> <span className="hidden sm:inline">Back</span>
          </button>
          <button
            onClick={submitExam}
            className="px-4 py-1.5 bg-white text-navy rounded-lg text-sm font-semibold hover:bg-parchment-dark whitespace-nowrap"
          >
            Submit <span className="hidden sm:inline">{typeLabel}</span>
          </button>
        </div>
      </div>

      {caseViewIdx !== null && caseMaterials[caseViewIdx] && (
        <DocumentViewerModal
          materialId={caseMaterials[caseViewIdx].version_id}
          fallbackName={caseMaterials[caseViewIdx].file_name}
          onClose={() => setCaseViewIdx(null)}
        />
      )}

      {persistWarning && (
        <div className="bg-amber-50 border-x border-amber-200 px-5 py-2 text-xs text-amber-700">
          Unable to save progress locally. If you refresh, some answers may be lost.
        </div>
      )}

      {/* Question navigation grid */}
      <div className="bg-white border-x border-border px-3 sm:px-5 py-3">
        {/* U4 — two distinct progress counters, kept visually separate so they
            aren't confused: the assignment-level question position (left) vs. the
            follow-up turn within THIS question's conversation (middle). */}
        <div className="flex items-center justify-between gap-2 text-xs text-muted mb-2">
          <span className="font-medium text-ink-light">Question {current + 1} of {N}</span>
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gold/10 text-gold font-medium"
            title="Follow-up turns within this question's conversation"
          >
            <MessageSquare className="w-3 h-3" /> Turn {Math.min((cur?.attempts || 0) + 1, cur?.maxTurns ?? maxTurns)} of {cur?.maxTurns ?? maxTurns}
          </span>
          <span>{attemptedCount} answered &middot; {N - attemptedCount} remaining</span>
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {qData.map((q, i) => {
            const isCur = i === current;
            let bg = 'bg-parchment-dark text-ink-light border-border';
            if (q.attempted) bg = 'bg-success text-white border-success';
            else if (isCur) bg = 'bg-amber-400 text-white border-amber-400';

            return (
              <button
                key={i}
                onClick={() => goTo(i)}
                title={`Question ${i + 1}${q.attempted ? ' (answered)' : ''}`}
                className={`w-8 h-8 rounded-lg border text-xs font-bold cursor-pointer transition-colors ${bg} ${
                  isCur ? 'ring-2 ring-gold ring-offset-1' : ''
                }`}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
      </div>

      {/* Two-column layout */}
      <div className="flex-1 flex gap-3 sm:gap-5 bg-white border border-border border-t-0 rounded-b-xl p-3 sm:p-5">
        {/* Left: Chat thread */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Scrollable conversation */}
          <div
            ref={scrollRef}
            className="flex-1 max-h-[50vh] sm:max-h-[400px] overflow-y-auto pr-2 mb-4 space-y-4"
          >
            {cur?.turns.map((t, i) => (
              <div
                key={i}
                className={`flex flex-col ${t.role === 'student' ? 'items-end' : 'items-start'}`}
              >
                <span
                  className={`text-[10px] font-bold uppercase tracking-wide mb-1 flex items-center gap-1.5 ${
                    t.role === 'student' ? 'text-gold' : 'text-navy'
                  }`}
                >
                  {t.role === 'student' ? 'You' : 'Evaluator'}
                  {t.hint && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-semibold normal-case">
                      Hint · −5 EDS
                    </span>
                  )}
                </span>
                <div
                  className={`max-w-[85%] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap rounded-xl ${
                    t.role === 'student'
                      ? 'bg-navy text-white rounded-br-sm'
                      : t.hint
                        ? 'bg-amber-50 border border-amber-200 text-ink rounded-bl-sm'
                        : 'bg-parchment/60 border border-border text-ink rounded-bl-sm'
                  }`}
                >
                  {t.text}
                </div>
              </div>
            ))}
            {answerMutation.isPending && (
              <div className="flex items-center gap-2 py-2">
                <div className="flex gap-1">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="w-2 h-2 rounded-full bg-gold-light animate-bounce"
                      style={{ animationDelay: `${i * 0.15}s` }}
                    />
                  ))}
                </div>
                <span className="text-xs text-muted">Evaluating...</span>
              </div>
            )}
          </div>

          {/* Input area or done indicator */}
          {cur?.done ? (
            <div className="bg-success-bg border border-success/30 rounded-xl px-4 py-3 text-sm text-success font-medium mb-3">
              <CheckCircle className="w-4 h-4 inline -mt-0.5 mr-2" />
              Answer recorded. Use the navigation to continue.
            </div>
          ) : (
            <div className="mb-3">
              {answerSecondsLeft !== null && (
                <div className={`flex items-center gap-1.5 text-xs font-medium mb-1.5 ${answerSecondsLeft <= 15 ? 'text-red-600' : 'text-ink-light'}`}>
                  <Clock className="w-3.5 h-3.5" />
                  Time left for this answer: {Math.floor(answerSecondsLeft / 60)}:{String(answerSecondsLeft % 60).padStart(2, '0')}
                  <span className="text-muted font-normal">— submits automatically when it runs out</span>
                </div>
              )}
              {/* Demo speaking tests are voice-only — the typed-answer box is
                  hidden; the mic dictates into the (unseen) draft and submits. */}
              {!isDemo ? (
                <textarea
                  ref={textareaRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Answer the question above... (Cmd+Enter to submit)"
                  disabled={answerMutation.isPending}
                  rows={3}
                  className="w-full px-4 py-3 border border-border rounded-xl text-sm leading-relaxed resize-none focus:outline-none focus:ring-2 focus:ring-gold focus:border-transparent disabled:opacity-50 disabled:bg-parchment/60"
                />
              ) : (
                <div className="text-center text-sm text-muted py-2">
                  {listening ? 'Listening — speak your answer…' : 'Tap the mic and speak your answer.'}
                </div>
              )}

              {/* Math input (P-Q): on quantitative questions, a formula pad to insert
                  symbols + a live rendered preview. Optional — the student may also just
                  type or speak the setup. */}
              {!isDemo && isQuant && (
                <div className="mt-2 rounded-xl border border-border bg-parchment/40 p-2.5">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-ink-light">Math input — type, or insert a symbol</span>
                    <span className="text-[11px] text-muted">no final number needed</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {MATH_KEYS.map((k) => (
                      <button
                        key={k.label}
                        type="button"
                        onClick={() => insertMath(k.insert)}
                        disabled={answerMutation.isPending}
                        title={`Insert ${k.label}`}
                        className="min-w-[2.2rem] px-2 py-1 rounded-md border border-border bg-white text-sm text-ink hover:bg-parchment disabled:opacity-50 transition-colors"
                      >
                        {k.label}
                      </button>
                    ))}
                  </div>
                  {draft.trim() && (
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="text-[11px] uppercase tracking-wide text-muted">Preview</span>
                      <span
                        className="text-base text-ink font-serif"
                        // Student's own draft, HTML-escaped inside mathPreview before formatting.
                        dangerouslySetInnerHTML={{ __html: mathPreview(draft) }}
                      />
                    </div>
                  )}
                  {/* Final-answer field (P-Q execution model): typed only; optional. Shown
                      when the assignment weights the final number and this question has one. */}
                  {showFinalAnswer && (
                    <div className="mt-2.5 flex items-center gap-2 border-t border-border/60 pt-2.5">
                      <label htmlFor="final-answer" className="text-xs font-medium text-ink-light whitespace-nowrap">Final answer</label>
                      <input
                        id="final-answer" type="text" inputMode="decimal"
                        value={finalAnswer} onChange={(e) => setFinalAnswer(e.target.value)}
                        disabled={answerMutation.isPending}
                        placeholder="optional — the number this works out to"
                        className="flex-1 px-3 py-1.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gold disabled:opacity-50"
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="flex gap-2 mt-2">
                <button
                  onClick={toggleMic}
                  title={listening ? 'Stop dictation' : 'Answer by voice'}
                  className={`relative flex items-center justify-center px-3 py-2.5 rounded-lg border text-sm font-medium transition-colors ${
                    listening
                      ? `bg-success-bg border-success text-success ${speaking ? 'ring-2 ring-success/40 animate-pulse' : ''}`
                      : 'border-border text-ink-light hover:bg-parchment/60'
                  }`}
                >
                  <Mic className="w-4 h-4" />
                  {listening && (
                    <span className={`ml-1.5 inline-block w-2 h-2 rounded-full bg-success ${speaking ? 'animate-ping' : 'opacity-60'}`} />
                  )}
                </button>
                <button
                  onClick={() => { setTtsOn((v) => !v); if (ttsOn) audioRef.current?.pause(); }}
                  title={ttsOn ? 'Mute question audio' : 'Unmute question audio'}
                  className="flex items-center justify-center px-3 py-2.5 rounded-lg border border-border text-ink-light hover:bg-parchment/60 text-sm font-medium transition-colors"
                >
                  {ttsOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </button>
                <button
                  onClick={() => handleAnswer()}
                  disabled={!draft.trim() || answerMutation.isPending}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy-light disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {answerMutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Evaluating...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      Submit Answer
                    </>
                  )}
                </button>
              </div>
              {canAlternate && (
                <div className="mt-2 flex justify-end">
                  <button
                    onClick={askAlternate}
                    disabled={swapping || answerMutation.isPending}
                    title="Stuck? Get a different question on the same topic (once per question)."
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-ink-light hover:bg-parchment/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {swapping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Shuffle className="w-3.5 h-3.5" />}
                    Alternate question
                  </button>
                </div>
              )}
              {cur?.offerMoveOn && (
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-parchment/60 px-3 py-2 text-xs text-ink-light">
                  <span className="flex-1">No pressure — give it one more try above, or move on.</span>
                  <button
                    onClick={moveToNext}
                    className="inline-flex items-center gap-1 rounded-lg bg-navy px-3 py-1.5 text-xs font-medium text-white hover:bg-navy-light transition-colors"
                  >
                    Move to the next question <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {listening && (
                <div className="mt-2 flex items-center gap-2 text-xs text-muted">
                  <Mic className="w-3.5 h-3.5 flex-shrink-0 text-success" />
                  Dictation fills the box — check it reads right and edit any mishears before you submit.
                </div>
              )}
              {micNotice && (
                <div className="mt-2 flex items-start gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <Mic className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span className="flex-1">{micNotice}</span>
                  <button onClick={() => setMicNotice(null)} className="text-amber-500 hover:text-amber-700" title="Dismiss">&times;</button>
                </div>
              )}
              {!ttsAvailable && (
                <div className="mt-2 flex items-center gap-2 text-xs text-muted">
                  <VolumeX className="w-3.5 h-3.5 flex-shrink-0" />
                  Audio narration is unavailable right now — questions are shown on screen.
                </div>
              )}
            </div>
          )}

          {/* Prev / Next navigation */}
          <div className="flex items-center gap-3 mt-auto pt-2">
            <button
              onClick={() => goTo(current - 1)}
              disabled={current === 0}
              className="flex items-center gap-1 px-3 py-2 border border-border rounded-lg text-sm font-medium text-ink-light hover:bg-parchment/60 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" /> Previous
            </button>
            <div className="flex-1" />
            {current < N - 1 ? (
              <button
                onClick={() => goTo(current + 1)}
                className="flex items-center gap-1 px-3 py-2 border border-border rounded-lg text-sm font-medium text-ink-light hover:bg-parchment/60"
              >
                {cur?.attempted ? 'Next' : 'Skip'} <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                onClick={submitExam}
                className="flex items-center gap-1 px-4 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy-light"
              >
                Submit {typeLabel} <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Right sidebar: progress, plus the live EDS on ungraded work only */}
        <div className="w-80 flex-shrink-0 hidden lg:block">
          <div className="border border-border rounded-xl overflow-hidden">
            {/* Score display — hidden on assignments and exams: the mark is the
                professor's to release, so no draft number appears mid-attempt. */}
            {showDraftScores && (
              <div className="p-5 text-center">
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted mb-3">
                  Epistemic Depth Score
                </p>
                <EDSGauge score={edsScore} />
                {edsPending && (
                  <p className="flex items-center justify-center gap-1.5 text-[11px] text-muted mt-1">
                    <Loader2 className="w-3 h-3 animate-spin" /> Scoring your latest answer…
                  </p>
                )}
                <EDSBreakdown components={cur?.edsComponents ?? null} />
                <EDSExplainer className="mt-3 text-left" />
              </div>
            )}

            {/* Progress summary */}
            <div className={`px-4 py-3 ${showDraftScores ? 'border-t border-border/60' : ''}`}>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-muted font-semibold uppercase tracking-wide">
                  Progress
                </span>
                <span className="text-ink font-bold">
                  {attemptedCount}/{N}
                </span>
              </div>
              <div className="w-full bg-parchment-dark rounded-full h-2 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-gold to-gold-light rounded-full transition-all duration-500"
                  style={{ width: `${(attemptedCount / Math.max(N, 1)) * 100}%` }}
                />
              </div>
            </div>

            {/* Current question info */}
            <div className="border-t border-border/60 px-4 py-3">
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted mb-1">
                Current Question
              </p>
              <p className="text-sm text-ink-light font-medium">
                {questions[current]?.topic || `Question ${current + 1}`}
              </p>
              <p className="text-xs text-muted mt-1">
                Turn {Math.min((cur?.attempts || 0) + 1, cur?.maxTurns ?? maxTurns)} of {cur?.maxTurns ?? maxTurns} in this conversation
              </p>
            </div>
          </div>

          {/* Concept Map — practice only; hidden during graded assignments/exams
              so it can't be used as a scaffold on the real assessment. Once the
              answer flow is feeding the live graph (demo), show the "watch it think"
              panel: concepts ignite and causal links draw as they're demonstrated.
              Otherwise fall back to the static topic-coverage map.
              Hidden entirely on demo speaking tests (voice-only, no scaffold). */}
          {isPractice && !isDemo && (
            <div className="border border-border rounded-xl mt-3 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted mb-2 text-center">
                {graphNodes.length > 0 ? 'Your understanding, live' : 'Concept Map'}
              </p>
              {graphNodes.length > 0 ? (
                <LiveKnowledgeGraph
                  nodes={graphNodes}
                  edges={graphEdges}
                  litNodes={litNodes}
                  litEdges={litEdges}
                  currentTopic={questions[current]?.topic || null}
                />
              ) : (
                <ConceptGraphSVG
                  questions={questions}
                  qData={qData}
                  currentIndex={current}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
