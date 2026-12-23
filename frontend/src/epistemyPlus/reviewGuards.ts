// Professor-first review guards, mirrored from epistemy_plus/review.py so the UI itself
// never shows an AI suggestion early or without a quote (defense in depth — the backend
// enforces the same rules). Pure + unit-tested.

export interface Suggestion {
  id: string | number;
  quote: string;        // must appear verbatim in the transcript
  text: string;         // the suggestion shown to the professor
  [k: string]: unknown;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

// A quote is grounded only if it appears verbatim in the transcript (case / space /
// punctuation insensitive). An empty quote is never grounded.
export function quoteGrounded(quote: string, transcript: string): boolean {
  const q = normalize(quote);
  return q.length > 0 && normalize(transcript).includes(q);
}

// Split suggestions into those a professor may see (grounded) and the rest (suppressed
// — audit only, never rendered).
export function groundedSuggestions(suggestions: Suggestion[], transcript: string): {
  shown: Suggestion[];
  suppressed: Suggestion[];
} {
  const shown: Suggestion[] = [];
  const suppressed: Suggestion[] = [];
  for (const s of suggestions) {
    (quoteGrounded(s.quote, transcript) ? shown : suppressed).push(s);
  }
  return { shown, suppressed };
}

// Shadow mode: AI output is withheld until the professor's own grade is in.
export function revealWhenGraded<T>(professorGraded: boolean, aiOutput: T): T | null {
  return professorGraded ? aiOutput : null;
}
