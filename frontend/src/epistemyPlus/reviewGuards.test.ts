import { describe, it, expect } from 'vitest';
import { quoteGrounded, groundedSuggestions, revealWhenGraded } from './reviewGuards';

const TRANSCRIPT = 'Professor: what is the mechanism. Student: warfarin inhibits vitamin K epoxide reductase.';

describe('review guards (shadow mode + quote grounding)', () => {
  it('grounds a verbatim quote regardless of case/space/punctuation', () => {
    expect(quoteGrounded('Warfarin inhibits vitamin K epoxide reductase', TRANSCRIPT)).toBe(true);
    expect(quoteGrounded('vitamin k   epoxide, reductase', TRANSCRIPT)).toBe(true);
  });

  it('rejects a quote not in the transcript and an empty quote', () => {
    expect(quoteGrounded('it activates the enzyme', TRANSCRIPT)).toBe(false);
    expect(quoteGrounded('   ', TRANSCRIPT)).toBe(false);
  });

  it('shows only grounded suggestions', () => {
    const out = groundedSuggestions([
      { id: 1, quote: 'warfarin inhibits vitamin K epoxide reductase', text: 'ok' },
      { id: 2, quote: 'no such line', text: 'hallucinated' },
    ], TRANSCRIPT);
    expect(out.shown.map((s) => s.id)).toEqual([1]);
    expect(out.suppressed.map((s) => s.id)).toEqual([2]);
  });

  it('hides AI until the professor has graded', () => {
    const ai = { score: 7 };
    expect(revealWhenGraded(false, ai)).toBeNull();
    expect(revealWhenGraded(true, ai)).toBe(ai);
  });
});
