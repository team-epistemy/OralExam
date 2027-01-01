import { describe, it, expect } from 'vitest';
import { mathPreview, insertToken, MATH_KEYS } from './mathPreview';

describe('mathPreview', () => {
  it('renders exponents as superscripts', () => {
    expect(mathPreview('(1.005)^-48')).toBe('(1.005)<sup>-48</sup>');
    expect(mathPreview('x^2')).toBe('x<sup>2</sup>');
    expect(mathPreview('(1+r)^(n-1)')).toBe('(1+r)<sup>(n-1)</sup>');
  });

  it('swaps operators and symbols', () => {
    expect(mathPreview('300*48')).toBe('300×48');
    expect(mathPreview('r <= 1')).toBe('r ≤ 1');
    expect(mathPreview('future -> present')).toBe('future → present');
    expect(mathPreview('sqrt(2)')).toBe('√(2)');
  });

  it('escapes HTML so a typed tag cannot inject markup', () => {
    expect(mathPreview('a < b')).toBe('a &lt; b');
    expect(mathPreview('<script>')).not.toContain('<script>');
  });

  it('renders the full annuity setup readably', () => {
    expect(mathPreview('PV = 300*(1-(1.005)^-48)/0.005'))
      .toBe('PV = 300×(1-(1.005)<sup>-48</sup>)/0.005');
  });

  it('is empty for empty input', () => {
    expect(mathPreview('')).toBe('');
  });
});

describe('insertToken', () => {
  it('inserts at the caret and advances past the token', () => {
    const { value, caret } = insertToken('PV = ', 5, 5, '^2');
    expect(value).toBe('PV = ^2');
    expect(caret).toBe(7);
  });

  it('lands the caret inside a just-opened group', () => {
    const { value, caret } = insertToken('', 0, 0, '()');
    expect(value).toBe('()');
    expect(caret).toBe(1);               // between the parens
    const r = insertToken('', 0, 0, 'sqrt(');
    expect(r.value).toBe('sqrt(');
    expect(r.caret).toBe(5);             // after the '(' (end)
  });

  it('replaces a selection', () => {
    const { value } = insertToken('abXYcd', 2, 4, '*');
    expect(value).toBe('ab*cd');
  });
});

describe('MATH_KEYS', () => {
  it('covers the core finance symbols and never ships an empty insert', () => {
    const labels = MATH_KEYS.map((k) => k.label);
    expect(labels).toContain('√');
    expect(labels).toContain('xⁿ');
    expect(MATH_KEYS.every((k) => k.insert.length > 0)).toBe(true);
  });
});
