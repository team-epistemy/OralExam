import { describe, it, expect } from 'vitest';
import { placeholderSuggestions } from './demoScoring';
import { groundedSuggestions } from './reviewGuards';
import type { ExamSegment } from './examStore';

const TRANSCRIPT: ExamSegment[] = [
  { text: 'What is the mechanism of warfarin?', speaker: 'professor' },
  { text: 'It inhibits vitamin K epoxide reductase.', speaker: 'student' },
  { text: 'And an interaction?', speaker: 'professor' },
  { text: 'Many antibiotics raise the bleeding risk.', speaker: 'student' },
];

describe('demo placeholder scoring', () => {
  it('emits one suggestion per non-empty student utterance', () => {
    const s = placeholderSuggestions(TRANSCRIPT);
    expect(s.map((x) => x.quote)).toEqual([
      'It inhibits vitamin K epoxide reductase.',
      'Many antibiotics raise the bleeding risk.',
    ]);
  });

  it('every placeholder suggestion is grounded in the transcript (passes the real guard)', () => {
    const text = TRANSCRIPT.map((s) => s.text).join(' ');
    const { shown, suppressed } = groundedSuggestions(placeholderSuggestions(TRANSCRIPT), text);
    expect(suppressed).toHaveLength(0);
    expect(shown).toHaveLength(2);
  });

  it('ignores professor lines and empty student lines', () => {
    expect(placeholderSuggestions([{ text: '   ', speaker: 'student' }])).toHaveLength(0);
    expect(placeholderSuggestions([{ text: 'q', speaker: 'professor' }])).toHaveLength(0);
  });
});
