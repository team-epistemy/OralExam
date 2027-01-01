// Lightweight "rendered formula pad" preview (P-Q math input). Turns a plain-text
// setup the student typed — e.g. `PV = 300*(1-(1.005)^-48)/0.005` — into readable
// HTML with superscript exponents and math symbols, WITHOUT a math library.
//
// The output is rendered into the student's own answer box only (self-facing), but we
// still HTML-escape first so a stray `<`/`>`/`&` can never inject markup.

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Render a typed math setup as a safe HTML string for preview. */
export function mathPreview(text: string): string {
  if (!text) return '';
  // Multi-char operators first (before escaping turns < / > into entities).
  let s = text
    .replace(/<=/g, '≤')
    .replace(/>=/g, '≥')
    .replace(/->/g, '→')
    .replace(/!=/g, '≠');
  s = escapeHtml(s);
  // Exponent: ^ followed by an optional minus and a word, or a parenthesised group.
  s = s.replace(/\^(-?\w+|\([^)]*\))/g, (_m, g: string) => `<sup>${g}</sup>`);
  // Single-char / word symbols (safe — contain no angle brackets).
  s = s
    .replace(/\*/g, '×')
    .replace(/\bsqrt\(/gi, '√(')
    .replace(/\bpi\b/gi, 'π')
    .replace(/\bsum\b/gi, 'Σ')
    .replace(/\binf(inity)?\b/gi, '∞');
  return s;
}

// The formula-pad buttons: a label shown on the key and the raw token inserted into
// the answer textarea at the cursor. Kept here (not JSX) so it's unit-testable.
export interface MathKey { label: string; insert: string }

export const MATH_KEYS: MathKey[] = [
  { label: 'x²', insert: '^2' },
  { label: 'xⁿ', insert: '^' },
  { label: '√', insert: 'sqrt(' },
  { label: '( )', insert: '()' },
  { label: '∕', insert: '/' },
  { label: '×', insert: '*' },
  { label: '−', insert: '-' },
  { label: '+', insert: '+' },
  { label: '=', insert: '=' },
  { label: '≤', insert: '<=' },
  { label: '≥', insert: '>=' },
  { label: 'π', insert: 'pi' },
  { label: 'Σ', insert: 'sum' },
];

/** Insert `token` into `value` at [selStart, selEnd]; returns the new value and where
 *  the caret should land (inside the parens for "()"/"sqrt(", else after the token). */
export function insertToken(value: string, selStart: number, selEnd: number, token: string):
  { value: string; caret: number } {
  const before = value.slice(0, selStart);
  const after = value.slice(selEnd);
  const next = before + token + after;
  // Land the caret inside a just-opened group so the student types the argument next.
  let caret = selStart + token.length;
  if (token.endsWith('(') || token === '()') caret = selStart + token.length - (token === '()' ? 1 : 0);
  return { value: next, caret };
}
