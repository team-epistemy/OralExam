import { get, post, createSSEConnection } from './client';

// ── Types ────────────────────────────────────────────────────────────────────

export interface ExamQuestion {
  question_id: string;
  topic: string;
  text: string;
  // This position already holds a swapped-in question (alternate or stress
  // fallback) — the one-per-question alternate is spent.
  alternate_used?: boolean;
  // P-Q: "quantitative" questions show the math input pad; "conceptual" (default) don't.
  modality?: QuestionModality;
  // P-Q execution model: the question carries a verified expected numeric answer, so the
  // Final-answer field can be shown (when the assignment also weights execution).
  has_execution?: boolean;
}

export interface StartExamResponse {
  session_id: string;
  questions: ExamQuestion[];
}

export interface EDSComponents {
  node_score: number;
  edge_score: number;
  r_gate: number;
  gen_score: number;
}

export interface AnswerResponse {
  feedback: string;
  probe: string;
  adequate: boolean;
  answered: boolean;
  eds_delta: number;
  eds_question?: number;
  eds_components?: EDSComponents;
  // Hybrid eval mode: the real EDS is scored asynchronously, so this answer carries
  // no eds_question yet. The exam screen polls getSessionEds to fill it in.
  eds_pending?: boolean;
  // Per-question follow-up budget (P-Q-2): scales with the question's complexity,
  // capped by the assignment max. Drives the "Turn X of N" display and the advance.
  max_turns?: number;
  // P-Q hint ladder: this examiner reply is a graded hint (a nudge on a stall) and
  // costs a little EDS. Shown with a "Hint" badge.
  hint?: boolean;
  // Examiner gave up probing a stuck question (repeated answer) → advance.
  move_on?: boolean;
  // Student couldn't answer after one scaffolding probe → stop probing and OFFER
  // to move on (`probe` carries the spoken offer). Does NOT auto-advance; the
  // student may still try once more or choose to move to the next question.
  offer_move_on?: boolean;
  // Student signalled stress → swap in an easier backup question in place.
  stressed?: boolean;
  replacement_question?: { text: string; topic: string; concept_id: string };
  // Examiner flagged this answer as a likely speech-to-text error (for review).
  transcription_suspect?: boolean;
  // Student asked a clarifying question — `probe` carries the examiner's
  // clarification; the turn is NOT scored and must not consume an attempt.
  clarify?: boolean;
}

export interface SessionStatus {
  session_id: string;
  status: 'active' | 'completed';
  current_turn: number;
  total_questions: number;
  eds_score: number;
  turns: Array<{ index: number; answered: boolean; score: number }>;
}

// ── API calls ────────────────────────────────────────────────────────────────

export interface CaseMaterial {
  material_id: string;
  version_id: string;
  file_name: string;
  source_type: string;
}

export async function getAssignmentCase(assignmentId: string): Promise<CaseMaterial[]> {
  const res = await get<{ materials: CaseMaterial[] }>(`/api/assignments/${assignmentId}/case`);
  return res.materials || [];
}

export async function startExamSession(assignmentId: string): Promise<StartExamResponse> {
  return post<StartExamResponse>(`/api/assignments/${assignmentId}/start`, {});
}

// Read-only view of what a student sees, for a professor. Never starts a session.
export interface AssignmentPreview {
  assignment_id: string;
  title: string;
  assignment_type: AssignmentType;
  status: string;
  difficulty: string;
  duration_minutes: number | null;
  answer_time_limit_seconds?: number | null;
  include_case: boolean;
  question_count: number;
  questions: Array<{ question_id: string; topic: string; text: string; index: number; sources?: QuestionSource[] }>;
  case_materials: CaseMaterial[];
}

export async function getAssignmentPreview(assignmentId: string): Promise<AssignmentPreview> {
  return get<AssignmentPreview>(`/api/assignments/${assignmentId}/preview`);
}

export async function submitAnswer(
  sessionId: string,
  questionIndex: number,
  answerText: string,
  audioKey?: string,
  finalAnswer?: string,   // P-Q: typed final numeric answer for a quantitative question
): Promise<AnswerResponse> {
  return post<AnswerResponse>(`/api/sessions/${sessionId}/answer`, {
    question_index: questionIndex,
    answer_text: answerText,
    ...(audioKey ? { audio_key: audioKey } : {}),
    ...(finalAnswer ? { final_answer: finalAnswer } : {}),
  });
}

// Phase B — answer audio. Mint a presigned PUT, upload the recorded clip, and
// (professor) fetch a presigned URL to re-listen. Authenticated exams only.
export async function getAnswerAudioUrl(
  sessionId: string, questionIndex: number, subTurnIndex: number,
): Promise<{ upload_url: string; audio_key: string }> {
  return post(`/api/sessions/${sessionId}/answer-audio-url`, {
    question_index: questionIndex, sub_turn_index: subTurnIndex,
  });
}

export async function uploadAnswerAudio(uploadUrl: string, blob: Blob): Promise<void> {
  const res = await fetch(uploadUrl, {
    method: 'PUT', headers: { 'Content-Type': 'audio/webm' }, body: blob,
  });
  if (!res.ok) throw new Error(`audio upload failed (${res.status})`);
}

export async function getTurnAudio(turnId: string): Promise<{ status: string; url: string | null }> {
  return get(`/api/turns/${turnId}/audio`);
}

// Report a client-side integrity event (tab switch, paste, …) during an exam.
// Detection only + non-punitive; fire-and-forget from the caller.
export type IntegrityEvent =
  | 'tab_hidden' | 'window_blur' | 'paste' | 'copy' | 'context_menu' | 'fullscreen_exit'
  | 'navigate_away';
// `detail` carries optional context (e.g. the destination URL for navigate_away),
// stored server-side for professor review where the browser exposes it.
export async function recordIntegrityEvent(sessionId: string, event: IntegrityEvent, detail?: string): Promise<void> {
  await post(`/api/sessions/${sessionId}/integrity`, { event, detail });
}

export async function getSessionStatus(sessionId: string): Promise<SessionStatus> {
  return get<SessionStatus>(`/api/sessions/${sessionId}/status`);
}

// Swap the question at `questionIndex` for a different one on the same topic
// (practice tests + assignments, once per question). The original's answers stop
// counting; the alternate runs the normal multi-turn flow.
export async function requestAlternateQuestion(
  sessionId: string, questionIndex: number,
): Promise<{ probe: string; replacement_question: { question_id: string; text: string; topic: string; concept_id: string } }> {
  return post(`/api/sessions/${sessionId}/alternate`, { question_index: questionIndex });
}

export async function completeSession(sessionId: string): Promise<void> {
  await post(`/api/sessions/${sessionId}/complete`, {});
}

// ── Results ──────────────────────────────────────────────────────────────────

export interface ExamResult {
  session_id: string;
  assignment_id: string;
  // null until the professor releases the grade on a graded item — the draft EDS
  // is never shown to the student as a mark. Practice tests are always released.
  score: number | null;
  grade_released?: boolean;
  total_questions: number;
  questions_answered: number;
  feedback: string;
  // Feedback 2 (session level): the "what a full score still needs" narrative, shown
  // alongside `feedback` so the two variants can be compared. Empty string when the
  // session isn't finished, or withheld with the score on an unreleased graded item.
  feedback_v2?: string;
  components?: EDSComponents | null;
  // Weakest sub-topics, named specifically (S-C-5.3); empty until a grade is released
  // on graded items. Lowest-first, at most two.
  focus_areas?: string[];
  question_results: {
    question_id: string;
    question_text: string;
    answer: string;
    score?: number;
    feedback?: string;
    // Feedback 2 (per answer): 2-3 sentences naming what this answer still needs for
    // full credit. Absent when the question has no rubric (no expected_path).
    feedback_v2?: string;
    components?: EDSComponents | null;
    // One entry per question (probe turns grouped). The full exchange — student
    // answers and examiner replies in order — for a faithful transcript. Evaluator
    // turns are withheld until a graded item's score is released.
    exchange?: { role: string; text: string }[];
  }[];
  completed_at: string;
}

export async function getExamResults(assignmentId: string): Promise<ExamResult> {
  return get<ExamResult>(`/api/assignments/${assignmentId}/results`);
}

// Live per-question EDS for an in-progress session. In hybrid eval mode the EDS is
// scored asynchronously (a beat after the answer), so the exam screen polls this to
// fill the gauge once the background score lands. `pending` is true while any of a
// question's turns is still awaiting its async score.
export interface SessionEds {
  questions: { question_index: number; eds: number; pending: boolean; components?: EDSComponents | null }[];
}

export async function getSessionEds(sessionId: string): Promise<SessionEds> {
  return get<SessionEds>(`/api/sessions/${sessionId}/eds`);
}

// ── SSE (kept for SSEProvider compatibility) ─────────────────────────────────

export function connectToExamSSE(sessionId: string): EventSource {
  return createSSEConnection(`/api/sessions/${sessionId}/stream`);
}

// ── Exam builder: 3 deterministic variants from the concept graph ────────────

// Where a question came from — returned on PROFESSOR payloads only (never to
// students). `locator` is "Slide 12" / "Pages 4–5", or null when only the
// file is known (concept-level provenance, or a format without pages).
export interface QuestionSource {
  file_name: string;
  material_version_id: string;
  source_type?: string | null;
  locator: string | null;
}

export interface ExamVariantQuestion {
  topic: string;
  concept_id: string;
  q: string;
  sources?: QuestionSource[];
  // P-Q per-question modality (mixed assignments). Carried from build → preview → assign.
  modality?: QuestionModality;
}

export interface ExamVariantDistribution {
  id: string;
  label: string;
  count: number;
}

export interface ExamVariant {
  id: string;
  bank_key: string;
  title: string;
  badge: string;
  badge_label: string;
  angle_label?: string;
  description: string;
  q_count: number;
  duration: string;
  eds_focus: string;
  distribution: ExamVariantDistribution[];
  questions: ExamVariantQuestion[];
}

export interface BuildExamResponse {
  status: string;
  concept_count?: number;
  variants?: ExamVariant[];
  message?: string;
  needs_rebuild?: boolean;   // stored banks were empty -> generic templates used
}

export type QuestionModality = 'conceptual' | 'quantitative';

export interface BuildExamConfig {
  q_count: number;
  exam_len: number;
  difficulty: 'recall' | 'balanced' | 'deep';
  concept_ids?: string[];
  // P-Q: "quantitative" authors explain-the-setup questions (set up the calculation,
  // explain each term, no final number required). Defaults to "conceptual" server-side.
  modality?: QuestionModality;
  // Fraction (0..1) of the assignment that is quantitative, for a MIXED assignment.
  quant_proportion?: number;
}

export async function buildExam(courseId: string, cfg: BuildExamConfig): Promise<BuildExamResponse> {
  return post<BuildExamResponse>(`/api/courses/${courseId}/exams/build`, cfg);
}

// Author FRESH questions with the LLM at the chosen difficulty (synchronous —
// slower than buildExam, used when the professor presses Regenerate).
export async function regenerateExam(courseId: string, cfg: BuildExamConfig): Promise<BuildExamResponse> {
  return post<BuildExamResponse>(`/api/courses/${courseId}/exams/regenerate`, cfg);
}

export interface AssignExamResult {
  status: string;
  assignment_id?: string;
  question_count?: number;
  message?: string;
}

export type AssignmentType = 'practice' | 'assignment' | 'exam';

export async function assignExam(
  courseId: string,
  body: { title: string; questions: ExamVariantQuestion[]; difficulty: string; modality?: QuestionModality; duration_minutes?: number; answer_time_limit_seconds?: number; assignment_type?: AssignmentType; include_case?: boolean; session_id?: string; scope_concepts?: string[]; draft?: boolean },
): Promise<AssignExamResult> {
  return post<AssignExamResult>(`/api/courses/${courseId}/exams/assign`, body);
}

// Edit an existing assignment in place, preserving its id (continued-draft /
// edit-assignment flows). Status is unchanged server-side; the caller flips a
// draft to active with publishAssignment afterward. Returns status 'error' with
// code 'has_attempts' if a real student has already started it.
export async function updateAssignment(
  assignmentId: string,
  body: { title: string; questions: ExamVariantQuestion[]; difficulty: string; modality?: QuestionModality; duration_minutes?: number; answer_time_limit_seconds?: number; assignment_type?: AssignmentType; include_case?: boolean; session_id?: string; scope_concepts?: string[] },
): Promise<AssignExamResult & { code?: string }> {
  return post<AssignExamResult & { code?: string }>(`/api/assignments/${assignmentId}/update`, body);
}

export async function publishAssignment(assignmentId: string): Promise<{ status: string; assignment_id: string }> {
  return post<{ status: string; assignment_id: string }>(`/api/assignments/${assignmentId}/publish`);
}

export async function discardDraft(assignmentId: string): Promise<{ status: string; assignment_id: string }> {
  return post<{ status: string; assignment_id: string }>(`/api/assignments/${assignmentId}/discard`);
}
