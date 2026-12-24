// Placeholder "scoring" for the live demo / shadow exam-day: there is no rubric scorer
// yet (Sprint 0/3), so we surface each student utterance back as a quote-backed
// observation. Every suggestion's quote is a verbatim student line, so it passes the
// real quote-grounding guard — demonstrating the review mechanic on a live transcript
// without inventing content. Swapped for the real scorer once the rubric lands.
import type { ExamSegment } from './examStore';
import type { Suggestion } from './reviewGuards';

export function placeholderSuggestions(transcript: ExamSegment[]): Suggestion[] {
  return transcript
    .filter((s) => s.speaker === 'student' && s.text.trim())
    .map((s, i) => ({
      id: `demo-${i}`,
      quote: s.text,
      text: 'Student response captured — rubric scoring pending.',
    }));
}
