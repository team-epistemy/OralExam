import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Send, Loader2, CheckCircle, ChevronLeft, ChevronRight, Clock, Mic, Volume2, VolumeX, BookOpen, MessageSquare } from 'lucide-react';
import { downloadTranscriptPdf, examTranscript } from '../../transcript';
import { typeNoun, typeNounLower } from '../../assignmentType';
import { startExamSession, submitAnswer, getSessionStatus, completeSession, getAssignmentCase, publishAssignment, discardDraft, transcribeAudio, recordIntegrityEvent, type IntegrityEvent } from '../../api/exam';
import type { CaseMaterial } from '../../api/exam';
import { demoMeta, demoCase, demoStart, demoAnswer, demoComplete, demoTts, demoTranscribe } from '../../api/demo';
import { get } from '../../api/client';
import { API_BASE_URL } from '../../config';
import DocumentViewerModal from '../../components/DocumentViewerModal';
import { EDSGauge, EDSBreakdown, EDSExplainer } from '../../components/Eds';
import type { ExamQuestion, AnswerResponse, EDSComponents } from '../../api/exam';
import ProctoringConsent from '../../components/ProctoringConsent';
import { useProctoring } from '../../proctoring/useProctoring';
import { uploadAnswerAudio } from '../../api/proctoring';

// ── Types ────────────────────────────────────────────────────────────────────

interface Turn {
  role: 'evaluator' | 'student';
  text: string;
}

interface QuestionState {
  turns: Turn[];
  attempts: number;
  attempted: boolean;
  done: boolean;
  score: number;
  edsComponents: EDSComponents | null;
}

type Phase = 'loading' | 'ready' | 'taking' | 'review' | 'done';

const MAX_TURNS = 5;
const TIMER_WARNING_SECONDS = 5 * 60;
const TIMER_CRITICAL_SECONDS = 60;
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
}

async function fetchAssignmentMeta(assignmentId: string): Promise<AssignmentMeta> {
  const data = await get<{ config?: { time_limit_minutes?: number; max_questions?: number }; assignment_type?: string; text_first?: boolean }>(`/api/assignments/${assignmentId}`);
  return {
    duration_minutes: data.config?.time_limit_minutes ?? null,
    question_count: data.config?.max_questions ?? null,
    assignment_type: data.assignment_type ?? 'assignment',
    text_first: data.text_first ?? true,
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

  // Position nodes in a 3-column grid
  const COLS = 3;
  const NODE_R = 24;
  const COL_GAP = 84;
  const ROW_GAP = 72;
  const PAD_X = 46;
  const PAD_Y = 40;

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

  // SVG dimensions based on grid
  const totalRows = Math.ceil(topicOrder.length / COLS);
  const W = PAD_X * 2 + (COLS - 1) * COL_GAP;
  const H = PAD_Y * 2 + Math.max(0, totalRows - 1) * ROW_GAP;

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
            <path d="M0,0 L0,6 L6,3 z" fill="#a78bfa" />
          </marker>
          <marker id="edge-arrow-active" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L0,6 L6,3 z" fill="#7c3aed" />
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
              stroke={active ? '#7c3aed' : '#d1d5db'}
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

          let fill = '#f3f4f6'; // gray-100
          let stroke = '#d1d5db'; // gray-300
          let textFill = '#6b7280'; // gray-500
          let strokeWidth = 1.5;

          if (isTraversed) {
            fill = '#dbeafe'; // blue-100
            stroke = '#2563eb'; // blue-600
            textFill = '#1e40af'; // blue-800
            strokeWidth = 2;
          }
          if (isCurrent) {
            fill = isTraversed ? '#bfdbfe' : '#fef3c7'; // blue-200 or amber-100
            stroke = isTraversed ? '#2563eb' : '#f59e0b'; // blue-600 or amber-500
            strokeWidth = 2.5;
          }

          // Truncate label for display
          const displayLabel =
            n.label.length > 14 ? n.label.slice(0, 12) + '...' : n.label;
          const words = displayLabel.split(' ');

          return (
            <g key={n.id}>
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
                y={n.y}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={9}
                fontWeight={600}
                fill={textFill}
                style={{ transition: 'fill 0.4s', userSelect: 'none' }}
              >
                {words.length === 1 ? (
                  words[0]
                ) : (
                  words.map((word, wi) => (
                    <tspan
                      key={wi}
                      x={n.x}
                      dy={wi === 0 ? -(words.length - 1) * 5 : 11}
                    >
                      {word}
                    </tspan>
                  ))
                )}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Coverage progress bar */}
      <div className="px-1">
        <div className="flex justify-between text-xs mb-1">
          <span className="text-gray-500 font-semibold uppercase tracking-wide text-[10px]">
            Coverage
          </span>
          <span className="text-gray-900 font-bold text-[10px]">
            {coveredCount}/{totalTopics} concepts
          </span>
        </div>
        <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-green-400 to-emerald-500 rounded-full transition-all duration-500"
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

  // Session state
  const [phase, setPhase] = useState<Phase>('loading');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [current, setCurrent] = useState(0);
  const [qData, setQData] = useState<QuestionState[]>([]);
  const [draft, setDraft] = useState('');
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
  // Subject-exam ASR on GCP: record then transcribe via Google STT (VITE_SUBJECT_ASR
  // =google), vs the browser Web Speech API otherwise. Speaking exam keeps Azure.
  const useGoogleAsr = import.meta.env.VITE_SUBJECT_ASR === 'google';
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recStreamRef = useRef<MediaStream | null>(null);
  // Latest recorded answer clip (Google-STT path), kept after transcription so
  // the submit handler can upload it for instructor re-listen (authed exams only).
  const lastAudioBlobRef = useRef<Blob | null>(null);
  const spokenRef = useRef<string>('');
  // Org "text-first render" flag (from assignment meta): true = show probe immediately +
  // play TTS async; false = reveal probe text together with the audio. Kept in a ref so
  // the answer-mutation callback reads the current value.
  const textFirstRef = useRef<boolean>(true);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [ttsOn, setTtsOn] = useState(true);
  // Honest audio/mic states: whether spoken questions are actually available,
  // and a non-destructive inline notice for mic problems (never the full error
  // screen — a mic hiccup must not blow away an in-progress exam).
  const [ttsAvailable, setTtsAvailable] = useState(true);
  const [micNotice, setMicNotice] = useState<string | null>(null);

  // Camera-snapshot proctoring — authed exams only (never demo links or preview).
  const needsProctor = !preview && !isDemo;
  const [proctorConsent, setProctorConsent] = useState<'pending' | 'granted' | 'declined'>(
    !preview && !isDemo ? 'pending' : 'granted');
  const { captureResponse: proctorCapture } = useProctoring({
    sessionId: sessionId ?? '',
    enabled: needsProctor && proctorConsent === 'granted' && phase === 'taking' && !!sessionId,
  });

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
    if (rec) { try { rec.onend = null; rec.stop(); } catch { /* already stopped */ } }
    // Google-STT path: hard-stop the recorder WITHOUT transcribing (clear onstop),
    // so a programmatic stop (submit / question change / unmount) never appends a
    // stale transcript to the next answer.
    const mr = mediaRecRef.current; mediaRecRef.current = null;
    if (mr) { try { mr.onstop = null; if (mr.state !== 'inactive') mr.stop(); } catch { /* already stopped */ } }
    recStreamRef.current?.getTracks().forEach((t) => t.stop());
    setListening(false);
    setSpeaking(false);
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

  const toggleMic = async () => {
    // Google-STT path (GCP): record a clip, transcribe on stop, append to the box.
    if (useGoogleAsr) {
      if (listening) {
        // User stop → transcribe: let the recorder's onstop handle it.
        const mr = mediaRecRef.current;
        if (mr && mr.state !== 'inactive') { try { mr.stop(); } catch { /* ok */ } }
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicNotice("Voice input isn't available in this browser — you can type your answer instead."); return;
      }
      if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }  // cut question audio
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recStreamRef.current = stream;
        const mr = new MediaRecorder(stream);
        recChunksRef.current = [];
        mr.ondataavailable = (e) => { if (e.data.size) recChunksRef.current.push(e.data); };
        mr.onstop = async () => {
          recStreamRef.current?.getTracks().forEach((t) => t.stop());
          const blob = new Blob(recChunksRef.current, { type: mr.mimeType || 'audio/webm' });
          mediaRecRef.current = null;
          setListening(false); setSpeaking(false);
          if (!blob.size) return;
          // Keep the clip for upload on submit (non-demo); the ASR transcript
          // still drives the answer text below.
          lastAudioBlobRef.current = isDemo ? null : blob;
          setTranscribing(true);
          try {
            const transcript = isDemo ? await demoTranscribe(demoToken!, blob) : await transcribeAudio(blob);
            if (transcript) setDraft((prev) => (prev ? prev + ' ' : '') + transcript.trim());
            else setMicNotice("Didn't catch any speech — try again, or type your answer.");
          } catch {
            setMicNotice('Transcription failed — you can type your answer instead.');
          } finally { setTranscribing(false); }
        };
        mediaRecRef.current = mr;
        mr.start();
        setMicNotice(null); setListening(true);
      } catch {
        setMicNotice('Could not start the microphone. You can type your answer instead.');
      }
      return;
    }

    const SR = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any });
    const Ctor = SR.SpeechRecognition || SR.webkitSpeechRecognition;
    if (!Ctor) { setMicNotice("Voice input isn't supported in this browser — try Chrome, Edge, or Safari. You can type your answer instead."); return; }
    if (listening) { stopMic(); return; }
    // Student is taking the floor: cancel any question audio outright (not paused —
    // it won't resume), so the examiner's voice doesn't talk over the answer.
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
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
  const assignmentType = meta?.assignment_type || 'assignment';
  const isPractice = assignmentType === 'practice';
  // Human label for the task type, surfaced on every screen and button so a student
  // always knows whether this is a practice test, assignment, or exam (S-E-2.1/3.1/4.x).
  const typeLabel = typeNoun(assignmentType);
  const typeLower = typeNounLower(assignmentType);
  // On a graded item the in-app EDS and the evaluator's remarks are drafts, not a
  // mark: they stay hidden until the professor releases a grade, so this screen
  // matches the Results page. Practice is exempt, and a professor preview sees all.
  const showDraftScores = isPractice || preview;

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
      }));
      setSessionId(res.session_id);
      setQuestions(res.questions);
      setQData(initialQData);
      setStartTime(now);
      setDurationMinutes(dur);
      setPhase('taking');
      if (!preview && !isDemo) saveExamState(assignmentId, {
        version: EXAM_STATE_VERSION,
        sessionId: res.session_id,
        questions: res.questions,
        qData: initialQData,
        current: 0,
        startTime: now,
        durationMinutes: dur,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to start this ${typeNounLower(meta?.assignment_type)}`);
    } finally {
      setStarting(false);
    }
  }, [assignmentId, starting, meta, durationMinutes, isPractice, practiceTimed, preview]);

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

  // ── Exam integrity logging (detect-and-flag) ───────────────────────────────
  // Authenticated exams only, during the attempt: report tab switches, window
  // blur, paste/copy, context-menu, and fullscreen-exit so the professor can see
  // them in GradeView. Detection only — a browser can't block other apps — and
  // non-punitive. Each event type is throttled so a flurry counts once.
  useEffect(() => {
    if (preview || isDemo || !sessionId || phase !== 'taking') return;
    const last: Record<string, number> = {};
    const report = (event: IntegrityEvent) => {
      const now = Date.now();
      if (last[event] && now - last[event] < 2000) return;   // throttle per type
      last[event] = now;
      void recordIntegrityEvent(sessionId, event).catch(() => {});
    };
    const onVis = () => { if (document.hidden) report('tab_hidden'); };
    const onBlur = () => report('window_blur');
    const onPaste = () => report('paste');
    const onCopy = () => report('copy');
    const onCtx = () => report('context_menu');
    const onFs = () => { if (!document.fullscreenElement) report('fullscreen_exit'); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', onBlur);
    document.addEventListener('paste', onPaste);
    document.addEventListener('copy', onCopy);
    document.addEventListener('contextmenu', onCtx);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('contextmenu', onCtx);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, [preview, isDemo, sessionId, phase]);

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

  // ── Submit answer mutation ─────────────────────────────────────────────────

  const answerMutation = useMutation({
    mutationFn: async ({ questionIndex, text }: { questionIndex: number; text: string }) => {
      if (!sessionId) throw new Error('No session');
      return isDemo ? demoAnswer(demoToken!, sessionId, questionIndex, text)
                    : submitAnswer(sessionId, questionIndex, text);
    },
    onSuccess: (data: AnswerResponse, variables) => {
      const { questionIndex } = variables;

      // ── Stress fallback: the backend swapped in an easier backup question for
      //    this slot. Replace the question in place, reset its conversation, and
      //    narrate the reassurance + new question. No score is committed here.
      if (data.replacement_question) {
        const rq = data.replacement_question;
        const reassure = data.probe || "No problem — let's try a different question.";
        setQuestions((prev) => prev.map((q, i) =>
          i === questionIndex ? { ...q, text: rq.text, topic: rq.topic } : q));
        setQData((prev) => prev.map((q, i) => i === questionIndex ? {
          ...q,
          turns: [...q.turns,
            { role: 'evaluator' as const, text: reassure },
            { role: 'evaluator' as const, text: `Question ${questionIndex + 1}. ${rq.text}` }],
          attempts: 0, attempted: false, done: false, score: 0, edsComponents: null,
        } : q));
        setDraft('');
        spokenRef.current = '';   // let the auto-speak narrate the new question
        scrollBottom();
        return;
      }

      const attempt = (qData[questionIndex]?.attempts || 0) + 1;
      const maxed = attempt >= MAX_TURNS;
      // Advance on the turn cap OR when the backend decides the student is stuck
      // repeating the same answer and we should move on.
      const advance = maxed || !!data.move_on;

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
              turns: [...q.turns, { role: 'evaluator', text: bubble }],
              attempts: attempt,
              attempted: true,
              done: advance,
              score: data.eds_question ?? Math.min(1, q.score + data.eds_delta / 10),
              edsComponents: data.eds_components ?? null,
            };
          }),
        );
        scrollBottom();
        // On a stuck move-on, gently advance to the next question after the
        // examiner's line has been shown (and had a beat to narrate).
        if (data.move_on && questionIndex < N - 1) {
          setTimeout(() => goTo(questionIndex + 1), 1400);
        }
      };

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

  const handleAnswer = useCallback(() => {
    if (!draft.trim() || answerMutation.isPending || timerExpired) return;
    const studentText = draft.trim();
    stopMic();          // end dictation so it can't spill into the next turn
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

    if (needsProctor && proctorConsent === 'granted') proctorCapture(current);  // response snapshot
    // Upload the spoken-answer clip for instructor re-listen (authed exams only;
    // reuses the proctoring session_media plumbing). Fire-and-forget — never
    // blocks grading. turn_index is the question's sub-turn (this attempt).
    const clip = lastAudioBlobRef.current;
    lastAudioBlobRef.current = null;
    if (!isDemo && sessionId && clip && clip.size > 0) {
      void uploadAnswerAudio(sessionId, clip, current).catch(() => {});  // turn_index = question index
    }
    answerMutation.mutate({ questionIndex: current, text: studentText });
  }, [draft, current, answerMutation, scrollBottom, timerExpired, stopMic, needsProctor, proctorConsent, proctorCapture, isDemo, sessionId]);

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

  // ── Submit exam ────────────────────────────────────────────────────────────

  const submitExam = () => { stopSpeech(); stopMic(); setPhase('review'); };
  const confirmSubmit = async () => {
    stopSpeech();
    if (sessionId) {
      try { await (isDemo ? demoComplete(demoToken!, sessionId) : completeSession(sessionId)); } catch { /* best-effort */ }
    }
    if (assignmentId && !preview) clearExamState(assignmentId);
    if (timerRef.current) clearInterval(timerRef.current);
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
          <h2 className="text-lg font-semibold text-gray-900 mb-2">Unable to Start {typeLabel}</h2>
          <p className="text-sm text-gray-500 mb-4">{error}</p>
          <button
            onClick={() => navigate('/student/dashboard')}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // ── Proctoring consent gate (authed exams) ──────────────────────────────────
  if (needsProctor && proctorConsent === 'pending') {
    return <ProctoringConsent onConsent={() => setProctorConsent('granted')} onDecline={() => setProctorConsent('declined')} />;
  }
  if (needsProctor && proctorConsent === 'declined') {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-3">
          <h2 className="text-lg font-semibold text-gray-900">Camera consent required</h2>
          <p className="text-sm text-gray-500">This exam is proctored and can't be taken without camera monitoring. Contact your instructor if you believe this is a mistake.</p>
          <button onClick={() => navigate('/student/dashboard')} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">Return to dashboard</button>
        </div>
      </div>
    );
  }

  // ── Loading state ──────────────────────────────────────────────────────────

  if (phase === 'loading') {
    return (
      <div className="min-h-[80vh] flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-8 h-8 text-blue-600 animate-spin mx-auto mb-4" />
          <h2 className="text-lg font-semibold text-gray-900 mb-1">Preparing your {typeLower}...</h2>
          <p className="text-sm text-gray-500">Your questions will appear shortly</p>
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
          <div className="inline-flex items-center justify-center w-14 h-14 bg-blue-100 rounded-full mb-3">
            <BookOpen className="w-7 h-7 text-blue-600" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-600 mb-1">{typeLabel}</p>
          <h1 className="text-2xl font-bold text-gray-900">Before you begin</h1>
          <p className="text-sm text-gray-500 mt-1">
            The timer starts only when you press <span className="font-medium text-gray-700">Start {typeLabel}</span>.
          </p>
        </div>

        {/* Follow-up explainer — sets the expectation that each question is a
            short back-and-forth, not a one-shot answer. */}
        <div className="flex items-start gap-2.5 bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 mb-5 text-sm text-blue-900">
          <MessageSquare className="w-4 h-4 mt-0.5 flex-shrink-0 text-blue-600" />
          <span>Each question is a short conversation — the examiner may ask a few follow-up questions before moving on.</span>
        </div>

        {/* At a glance */}
        <div className="grid grid-cols-2 gap-3 mb-5">
          <div className="bg-white rounded-xl border border-gray-200 p-4 flex items-center gap-3">
            <CheckCircle className="w-5 h-5 text-blue-600 flex-shrink-0" />
            <div>
              <p className="text-lg font-bold text-gray-900">{qCount ?? '—'}</p>
              <p className="text-xs text-gray-500">Question{qCount === 1 ? '' : 's'}</p>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 p-4 flex items-center gap-3">
            <Clock className="w-5 h-5 text-blue-600 flex-shrink-0" />
            <div>
              <p className="text-lg font-bold text-gray-900">{mins ? `${mins} min` : 'Untimed'}</p>
              <p className="text-xs text-gray-500">Time limit</p>
            </div>
          </div>
        </div>

        {/* Timer is optional on practice tests */}
        {isPractice && (
          <div className="bg-white rounded-xl border border-gray-200 p-4 mb-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-gray-900">Use a timer</p>
              <p className="text-xs text-gray-500">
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
              className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40 ${practiceTimed ? 'bg-blue-600' : 'bg-gray-300'}`}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${practiceTimed ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        )}

        {/* How it works */}
        <div className="bg-white rounded-xl border border-gray-200 p-5 mb-5">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">How this works</h2>
          <ul className="space-y-2 text-sm text-gray-700">
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-green-500 mt-0.5 flex-shrink-0" /> It's oral — each question is read aloud, and the examiner may ask follow-up probes before moving on.</li>
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-green-500 mt-0.5 flex-shrink-0" /> Answer by voice (microphone) or by typing — your choice, and you can switch anytime.</li>
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-green-500 mt-0.5 flex-shrink-0" /> Your progress auto-saves; if you refresh, you'll resume where you left off.</li>
            <li className="flex gap-2"><CheckCircle className="w-4 h-4 text-green-500 mt-0.5 flex-shrink-0" /> Keep this {typeLower} open in a single browser tab.</li>
          </ul>
        </div>

        {/* The case */}
        {caseMaterials.length > 0 && (
          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-5">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">The case — review before you start</h2>
            <div className="space-y-2">
              {caseMaterials.map((m, i) => (
                <button
                  key={m.version_id}
                  onClick={() => setCaseViewIdx(i)}
                  className="w-full flex items-center gap-3 px-3 py-2 border border-gray-200 rounded-lg text-left hover:bg-gray-50 transition-colors"
                >
                  <BookOpen className="w-4 h-4 text-gray-500 flex-shrink-0" />
                  <span className="text-sm text-gray-800 flex-1 min-w-0 truncate">{m.file_name}</span>
                  <span className="text-xs text-blue-600 flex-shrink-0">View</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Audio check */}
        <div className="bg-white rounded-xl border border-gray-200 p-5 mb-5">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Audio check</h2>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={checkMic}
              disabled={micStatus === 'checking'}
              className="inline-flex items-center gap-2 px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors"
            >
              {micStatus === 'checking' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
              Check microphone
            </button>
            {micStatus === 'ok' && (
              <span className="text-sm text-green-600 inline-flex items-center gap-1"><CheckCircle className="w-4 h-4" /> Microphone ready</span>
            )}
            {micStatus === 'denied' && (
              <span className="text-sm text-amber-600">Mic blocked — you can still answer by typing.</span>
            )}
            {micStatus === 'unsupported' && (
              <span className="text-sm text-amber-600">Mic isn't available here — you can type your answers.</span>
            )}
          </div>
          <p className="text-xs text-gray-400 mt-2 inline-flex items-center gap-1">
            <Volume2 className="w-3.5 h-3.5 flex-shrink-0" /> Questions are read aloud when audio is available; you can always read them on screen too.
          </p>
        </div>

        {error && (
          <div className="p-3 mb-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>
        )}

        <button
          onClick={beginExam}
          disabled={starting}
          className="w-full flex items-center justify-center gap-2 py-3 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 transition-colors"
        >
          {starting ? <><Loader2 className="w-4 h-4 animate-spin" /> Starting…</> : `Start ${typeLabel} →`}
        </button>
        <button
          onClick={() => navigate('/student/dashboard')}
          className="w-full mt-2 py-2 text-sm text-gray-500 hover:text-gray-700 transition-colors"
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
          className="flex justify-between items-center gap-4 py-2 border-b border-gray-100 text-sm"
        >
          <span className="text-gray-700 truncate">
            Q{i + 1}. {questions[i]?.topic || questions[i]?.text}
          </span>
          <span
            className={`font-bold flex-shrink-0 ${
              q.attempted ? 'text-green-600' : 'text-gray-400'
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
        <div className="bg-white border border-gray-200 rounded-2xl p-10 text-center">
          <div className="text-4xl mb-2">&#128221;</div>
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-600 mb-1">{typeLabel}</p>
          <h1 className="text-2xl font-bold text-gray-900 mb-1">Ready to Submit</h1>
          <p className="text-gray-500 text-sm mb-5">
            {attemptedCount} of {N} questions answered &middot; {N - attemptedCount} skipped.
          </p>
          {showDraftScores && (
            <div className="flex justify-center mb-6">
              <EDSGauge score={edsScore} />
            </div>
          )}
          {statusList}

          <div className={`rounded-lg p-3 max-w-lg mx-auto mb-6 text-sm ${isPractice ? 'bg-blue-50 border border-blue-200 text-blue-800' : 'bg-amber-50 border border-amber-200 text-gray-700'}`}>
            {isPractice
              ? 'This is a practice test — ungraded, and you can retake it as many times as you like.'
              : 'Once you submit, your responses cannot be changed.'}
          </div>

          <div className="flex gap-3 justify-center flex-wrap">
            {!timerExpired && (
              <button
                onClick={backToExam}
                className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                <ChevronLeft className="w-4 h-4 inline -mt-0.5 mr-1" />
                Back to {typeLower}
              </button>
            )}
            <button
              onClick={confirmSubmit}
              className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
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
        <div className="bg-white border border-gray-200 rounded-2xl p-10 text-center">
          <div className="w-14 h-14 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle className="w-7 h-7 text-green-600" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-wide text-green-600 mb-1">{typeLabel}</p>
          <h1 className="text-2xl font-bold text-gray-900 mb-1">Submitted</h1>
          <p className="text-gray-500 text-sm mb-5">
            Your responses have been recorded. {attemptedCount} of {N} questions answered.
          </p>
          {/* Submitted graded work shows no number here either — same rule as Results. */}
          {showDraftScores ? (
            <div className="flex justify-center mb-6">
              <EDSGauge score={edsScore} />
            </div>
          ) : (
            <p className="text-sm text-gray-500 mb-6">
              Your score appears under Results once your professor releases it.
            </p>
          )}
          {statusList}

          <div className="flex gap-3 justify-center flex-wrap mb-5">
            <button
              onClick={() => setShowTranscript((s) => !s)}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              {showTranscript ? 'Hide Transcript' : 'View Transcript'}
            </button>
            <button
              onClick={downloadTranscript}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Download Transcript
            </button>
          </div>

          {showTranscript && (
            <div className="text-left max-w-xl mx-auto mb-6 max-h-[420px] overflow-y-auto border border-gray-200 rounded-xl p-4 bg-gray-50">
              {transcript.map((t) => (
                <div key={t.n} className="mb-4 pb-4 border-b border-gray-200 last:border-b-0 last:mb-0 last:pb-0">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-blue-600 mb-1">
                    Question {t.n} · {t.topic}
                  </div>
                  <div className="text-sm font-semibold text-gray-900 mb-2 leading-relaxed">
                    {t.question}
                  </div>
                  {t.exchange.length === 0 ? (
                    <div className="text-sm text-gray-400 italic">Skipped, no response.</div>
                  ) : (
                    t.exchange.map((e, ei) => (
                      <div key={ei} className="mb-1.5 text-sm leading-relaxed">
                        <span className={`font-bold ${e.who === 'Student' ? 'text-blue-600' : 'text-gray-700'}`}>
                          {e.who}:
                        </span>{' '}
                        <span className="text-gray-800 whitespace-pre-wrap">{e.text}</span>
                      </div>
                    ))
                  )}
                  <div className="text-xs text-gray-400 mt-2">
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
                className="px-5 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
              >
                Publish to Students
              </button>
              <button
                onClick={async () => { try { await discardDraft(assignmentId!); } finally { props.onExit?.(); } }}
                className="px-5 py-2.5 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50"
              >
                Discard preview
              </button>
            </div>
          ) : (
            <div className="flex gap-3 justify-center flex-wrap">
              {isPractice && (
                <button
                  onClick={retake}
                  className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
                >
                  Retake practice test
                </button>
              )}
              <button
                onClick={() => navigate('/student/dashboard')}
                className={`px-5 py-2 rounded-lg text-sm font-medium ${isPractice ? 'border border-gray-300 text-gray-700 hover:bg-gray-50' : 'bg-blue-600 text-white hover:bg-blue-700'}`}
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
    <div className="max-w-5xl mx-auto flex flex-col min-h-[80vh]">
      {preview && (
        <div className="flex items-center gap-2 bg-purple-50 border border-purple-200 text-purple-800 rounded-xl px-4 py-2.5 mb-3 text-sm">
          <span className="font-semibold">Preview</span>
          <span>— real grading runs, but nothing is saved for students.</span>
        </div>
      )}
      {/* Header bar */}
      <div className="bg-blue-600 rounded-t-xl px-5 py-3 flex items-center justify-between">
        <div>
          <p className="text-blue-200 text-[11px] font-semibold uppercase tracking-wide">
            {typeLabel}
          </p>
          <p className="text-white font-semibold text-lg">
            {questions[current]?.topic || 'Assessment'}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {caseMaterials.length > 0 && (
            <button
              onClick={() => setCaseViewIdx(0)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-white/15 text-white rounded-lg text-sm font-medium hover:bg-white/25"
              title="View the case document"
            >
              <BookOpen className="w-4 h-4" /> View Case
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
            onClick={() => navigate('/student/dashboard')}
            className="px-3 py-1.5 bg-white/10 text-white rounded-lg text-sm hover:bg-white/20"
          >
            <ChevronLeft className="w-4 h-4 inline -mt-0.5" /> Back
          </button>
          <button
            onClick={submitExam}
            className="px-4 py-1.5 bg-white text-blue-700 rounded-lg text-sm font-semibold hover:bg-blue-50"
          >
            Submit {typeLabel}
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
      <div className="bg-white border-x border-gray-200 px-5 py-3">
        {/* Two distinct progress counters, kept visually separate so they aren't
            confused: the assignment-level question position (left) vs. the
            follow-up turn within THIS question's conversation (middle). */}
        <div className="flex items-center justify-between gap-2 text-xs text-gray-400 mb-2">
          <span className="font-medium text-gray-500">Question {current + 1} of {N}</span>
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium"
            title="Follow-up turns within this question's conversation"
          >
            <MessageSquare className="w-3 h-3" /> Turn {Math.min((cur?.attempts || 0) + 1, MAX_TURNS)} of {MAX_TURNS}
          </span>
          <span>{attemptedCount} answered &middot; {N - attemptedCount} remaining</span>
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {qData.map((q, i) => {
            const isCur = i === current;
            let bg = 'bg-gray-100 text-gray-600 border-gray-200';
            if (q.attempted) bg = 'bg-green-500 text-white border-green-500';
            else if (isCur) bg = 'bg-amber-400 text-white border-amber-400';

            return (
              <button
                key={i}
                onClick={() => goTo(i)}
                title={`Question ${i + 1}${q.attempted ? ' (answered)' : ''}`}
                className={`w-8 h-8 rounded-lg border text-xs font-bold cursor-pointer transition-colors ${bg} ${
                  isCur ? 'ring-2 ring-blue-600 ring-offset-1' : ''
                }`}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
      </div>

      {/* Two-column layout */}
      <div className="flex-1 flex gap-5 bg-white border border-gray-200 border-t-0 rounded-b-xl p-5">
        {/* Left: Chat thread */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Scrollable conversation */}
          <div
            ref={scrollRef}
            className="flex-1 max-h-[400px] overflow-y-auto pr-2 mb-4 space-y-4"
          >
            {cur?.turns.map((t, i) => (
              <div
                key={i}
                className={`flex flex-col ${t.role === 'student' ? 'items-end' : 'items-start'}`}
              >
                <span
                  className={`text-[10px] font-bold uppercase tracking-wide mb-1 ${
                    t.role === 'student' ? 'text-blue-500' : 'text-blue-700'
                  }`}
                >
                  {t.role === 'student' ? 'You' : 'Evaluator'}
                </span>
                <div
                  className={`max-w-[85%] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap rounded-xl ${
                    t.role === 'student'
                      ? 'bg-blue-600 text-white rounded-br-sm'
                      : 'bg-gray-50 border border-gray-200 text-gray-800 rounded-bl-sm'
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
                      className="w-2 h-2 rounded-full bg-blue-400 animate-bounce"
                      style={{ animationDelay: `${i * 0.15}s` }}
                    />
                  ))}
                </div>
                <span className="text-xs text-gray-400">Evaluating...</span>
              </div>
            )}
          </div>

          {/* Input area or done indicator */}
          {cur?.done ? (
            <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-3 text-sm text-green-700 font-medium mb-3">
              <CheckCircle className="w-4 h-4 inline -mt-0.5 mr-2" />
              Answer recorded. Use the navigation to continue.
            </div>
          ) : (
            <div className="mb-3">
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Answer the question above... (Cmd+Enter to submit)"
                disabled={answerMutation.isPending}
                rows={3}
                className="w-full px-4 py-3 border border-gray-300 rounded-xl text-sm leading-relaxed resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent disabled:opacity-50 disabled:bg-gray-50"
              />
              <div className="flex gap-2 mt-2">
                <button
                  onClick={toggleMic}
                  disabled={transcribing}
                  title={transcribing ? 'Transcribing…' : listening ? 'Stop & transcribe' : 'Answer by voice'}
                  className={`relative flex items-center justify-center px-3 py-2.5 rounded-lg border text-sm font-medium transition-colors disabled:opacity-60 ${
                    listening
                      ? `bg-green-50 border-green-400 text-green-600 ${speaking ? 'ring-2 ring-green-300 animate-pulse' : ''}`
                      : 'border-gray-300 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {transcribing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
                  {listening && (
                    <span className={`ml-1.5 inline-block w-2 h-2 rounded-full bg-green-500 ${speaking ? 'animate-ping' : 'opacity-60'}`} />
                  )}
                </button>
                <button
                  onClick={() => { setTtsOn((v) => !v); if (ttsOn) audioRef.current?.pause(); }}
                  title={ttsOn ? 'Mute question audio' : 'Unmute question audio'}
                  className="flex items-center justify-center px-3 py-2.5 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 text-sm font-medium transition-colors"
                >
                  {ttsOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </button>
                <button
                  onClick={handleAnswer}
                  disabled={!draft.trim() || answerMutation.isPending}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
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
              {micNotice && (
                <div className="mt-2 flex items-start gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <Mic className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span className="flex-1">{micNotice}</span>
                  <button onClick={() => setMicNotice(null)} className="text-amber-500 hover:text-amber-700" title="Dismiss">&times;</button>
                </div>
              )}
              {!ttsAvailable && (
                <div className="mt-2 flex items-center gap-2 text-xs text-gray-500">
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
              className="flex items-center gap-1 px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" /> Previous
            </button>
            <div className="flex-1" />
            {current < N - 1 ? (
              <button
                onClick={() => goTo(current + 1)}
                className="flex items-center gap-1 px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                {cur?.attempted ? 'Next' : 'Skip'} <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                onClick={submitExam}
                className="flex items-center gap-1 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
              >
                Submit {typeLabel} <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Right sidebar: progress, plus the live EDS on ungraded work only */}
        <div className="w-64 flex-shrink-0 hidden lg:block">
          <div className="border border-gray-200 rounded-xl overflow-hidden">
            {/* Score display — hidden on assignments and exams: the mark is the
                professor's to release, so no draft number appears mid-attempt. */}
            {showDraftScores && (
              <div className="p-5 text-center">
                <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400 mb-3">
                  Epistemic Depth Score
                </p>
                <EDSGauge score={edsScore} />
                <EDSBreakdown components={cur?.edsComponents ?? null} />
                <EDSExplainer className="mt-3 text-left" />
              </div>
            )}

            {/* Progress summary */}
            <div className={`px-4 py-3 ${showDraftScores ? 'border-t border-gray-100' : ''}`}>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-gray-500 font-semibold uppercase tracking-wide">
                  Progress
                </span>
                <span className="text-gray-900 font-bold">
                  {attemptedCount}/{N}
                </span>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 to-blue-600 rounded-full transition-all duration-500"
                  style={{ width: `${(attemptedCount / Math.max(N, 1)) * 100}%` }}
                />
              </div>
            </div>

            {/* Current question info */}
            <div className="border-t border-gray-100 px-4 py-3">
              <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400 mb-1">
                Current Question
              </p>
              <p className="text-sm text-gray-700 font-medium">
                {questions[current]?.topic || `Question ${current + 1}`}
              </p>
              <p className="text-xs text-gray-400 mt-1">
                Turn {Math.min((cur?.attempts || 0) + 1, MAX_TURNS)} of {MAX_TURNS} in this conversation
              </p>
            </div>
          </div>

          {/* Concept Map — practice only; hidden during graded assignments/exams
              so it can't be used as a scaffold on the real assessment. */}
          {isPractice && (
            <div className="border border-gray-200 rounded-xl mt-3 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400 mb-2 text-center">
                Concept Map
              </p>
              <ConceptGraphSVG
                questions={questions}
                qData={qData}
                currentIndex={current}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
