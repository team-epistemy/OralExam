import type { QuestionSource } from './api/exam';

// "Lecture3.pptx · Slide 12" — one entry per source file, joined with "; ".
// A source without a locator shows the file name only (a page is never guessed).
export function formatQuestionSources(sources: QuestionSource[] | null | undefined): string {
  return (sources || [])
    .filter((s) => s && s.file_name)
    .map((s) => (s.locator ? `${s.file_name} · ${s.locator}` : s.file_name))
    .join('; ');
}
