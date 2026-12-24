// A small session-scoped store of completed exams so the exam-day and demo flows can
// hand a real (live-transcribed) exam to the Review screen. sessionStorage keeps it on
// the device for this tab only — the durable server copy arrives when the backend
// transcript endpoint is wired. Not the audio (that's the chunked upload); just the
// transcript + the professor's score/note for review.
import type { Suggestion } from './reviewGuards';

export interface ExamSegment {
  text: string;
  speaker: 'professor' | 'student';
}

export interface CompletedExam {
  id: string;
  student: string;
  createdAt: number;
  source: 'demo' | 'exam-day';
  transcript: ExamSegment[];
  suggestions: Suggestion[];
  score?: number | null;
  note?: string;
  signedOff?: boolean;
}

const KEY = 'epistemy-plus-exams';

function all(): CompletedExam[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || '[]') as CompletedExam[];
  } catch {
    return [];
  }
}

export function saveExam(exam: CompletedExam): void {
  const list = all().filter((e) => e.id !== exam.id);
  list.unshift(exam);
  sessionStorage.setItem(KEY, JSON.stringify(list.slice(0, 50)));
}

export function listExams(): CompletedExam[] {
  return all();
}

export function getExam(id: string): CompletedExam | undefined {
  return all().find((e) => e.id === id);
}
