// Deterministic rubric scorer for the auto demo. A real, inspectable stand-in for the
// Sprint-3 LLM rubric scorer: each criterion is met if the student's answer contains one
// of its key phrases, and the "quote" backing a met criterion is the student's own answer
// (so it passes the quote-grounding guard). Pure + unit-tested.

export interface Criterion {
  id: string;
  label: string;
  keywords: string[];   // met if the answer contains ANY of these (case-insensitive)
}

export interface QA {
  question: string;
  answer: string;
  criteria: Criterion[];
}

export interface SampleExam {
  id: string;
  student: string;
  questions: QA[];
}

export interface ScoredCriterion {
  id: string;
  label: string;
  met: boolean;
  quote: string | null;   // the grounded answer line when met
}

export interface ScoredQuestion {
  question: string;
  answer: string;
  criteria: ScoredCriterion[];
  score: number;
  max: number;
}

export interface ScoredExam {
  id: string;
  student: string;
  questions: ScoredQuestion[];
  score: number;
  max: number;
  percent: number;        // 0..100, rounded
}

function met(answer: string, keywords: string[]): boolean {
  const a = answer.toLowerCase();
  return keywords.some((k) => a.includes(k.toLowerCase()));
}

export function scoreQuestion(qa: QA): ScoredQuestion {
  const criteria: ScoredCriterion[] = qa.criteria.map((c) => {
    const hit = met(qa.answer, c.keywords);
    return { id: c.id, label: c.label, met: hit, quote: hit ? qa.answer : null };
  });
  return {
    question: qa.question,
    answer: qa.answer,
    criteria,
    score: criteria.filter((c) => c.met).length,
    max: criteria.length,
  };
}

export function scoreExam(exam: SampleExam): ScoredExam {
  const questions = exam.questions.map(scoreQuestion);
  const score = questions.reduce((n, q) => n + q.score, 0);
  const max = questions.reduce((n, q) => n + q.max, 0);
  return {
    id: exam.id, student: exam.student, questions, score, max,
    percent: max ? Math.round((score / max) * 100) : 0,
  };
}

export function band(percent: number): 'strong' | 'developing' | 'needs work' {
  if (percent >= 80) return 'strong';
  if (percent >= 60) return 'developing';
  return 'needs work';
}

export interface CohortResult {
  results: ScoredExam[];
  average: number;        // mean percent, rounded
}

export function scoreCohort(exams: SampleExam[]): CohortResult {
  const results = exams.map(scoreExam);
  const average = results.length
    ? Math.round(results.reduce((n, r) => n + r.percent, 0) / results.length)
    : 0;
  return { results, average };
}
