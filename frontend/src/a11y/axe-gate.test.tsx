// WCAG 2.1 AA conformance gate (sprint task A11Y-00 / matrix case GL-01).
//
// Renders each covered route/state and fails on any structural WCAG A/AA
// violation. This is the enforced foundation; each entry below maps to a case in
// "Epistemy WCAG 2.1 AA test cases.xlsx". Extending coverage to a new
// backend-free surface is one `coveredRoute` entry; stateful routes that need
// API fixtures (mid-exam, results, graph open, modal open) are tracked as
// `it.todo` below so the remaining matrix is visible.
import { describe, it, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import Login from '../pages/Login';
import Walkthrough from '../pages/tour/Walkthrough';
import { expectNoA11yViolations } from '../test/axe';

afterEach(cleanup);

describe('WCAG 2.1 AA — axe gate', () => {
  it('logged-out — sign-in page (GL-01, GL-08)', async () => {
    const { container } = render(<Login />);
    await expectNoA11yViolations(container);
  });

  // The product tour is fully self-contained (no backend), so every act is
  // gated. The stepper button for act i is labelled "<i+1>. <title>".
  describe('product tour /tour (GL-01)', () => {
    const acts = [
      'Set up the course',
      'Create a practice check',
      'Student takes it',
      'Review the class',
    ];
    acts.forEach((title, i) => {
      it(`act ${i + 1} — ${title}`, async () => {
        const { container, getByText } = render(<Walkthrough />);
        if (i > 0) fireEvent.click(getByText(new RegExp(`^${i + 1}\\. ${title}$`)));
        await expectNoA11yViolations(container);
      });
    });
  });

  // ── Fast-follow: stateful routes needing API fixtures (see A11Y-11..24) ──────
  // Each needs a mocked api module + seeded auth (localStorage token/user), the
  // pattern used by the existing page tests (e.g. TakeExam.preview.test.tsx).
  it.todo('mid-exam — TakeExam taking phase (EX-01, EX-05)');
  it.todo('results — student results page (VZ-01)');
  it.todo('graph open — CourseDetail Graph tab (VZ-03, VZ-04)');
  it.todo('modal open — assignment create dialog (IS-02)');
  it.todo('professor dashboard (GL-01)');
  it.todo('student dashboard (GL-01)');
});
