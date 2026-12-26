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
import { CausalBranchesView } from '../components/CausalBranches';
import type { CourseBranches } from '../api/performance';
import { expectNoA11yViolations } from '../test/axe';

afterEach(cleanup);

// Backend-free fixture: the causal-branches view is a pure presentational
// component, so it is gated here directly with planted data (one contributor).
const BRANCHES: CourseBranches = {
  participants: 200, representative: true, min_participants: 25, target: 0.6, n_weeks: 9,
  groups: [{ from: 1, to: 5 }, { from: 6, to: 9 }],
  topics: [
    { concept_id: 'reg', label: 'Regression basics', week: 3, pct_mastered: 0.48, n_attempted: 200, low_evidence: false, weak: true, review_first: null },
    { concept_id: 'clim', label: 'Climate adaptation', week: 9, pct_mastered: 0.45, n_attempted: 200, low_evidence: false, weak: true, review_first: 'reg' },
    { concept_id: 'found', label: 'Foundations', week: 1, pct_mastered: 0.82, n_attempted: 200, low_evidence: false, weak: false, review_first: null },
  ],
  links: [
    { src: 'reg', dst: 'clim', label: 'likely_contributor', n: 200, weak_src: 100, weak_dst: 90, weak_both: 78, effect: 0.42, low: 0.3, held_back: 42 },
    { src: 'found', dst: 'reg', label: 'no_clear_link', n: 200, weak_src: 36, weak_dst: 100, weak_both: 20, effect: 0.03, low: -0.02, held_back: 0 },
  ],
  review_first_overall: 'reg',
};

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

  describe('causal branches — Performance tab (P-P-2.x)', () => {
    it('focused graph + index + side panel', async () => {
      const { container } = render(<CausalBranchesView data={BRANCHES} canFlag={true} />);
      await expectNoA11yViolations(container);
    });
    it('show-all-topics list', async () => {
      const { container, getByText } = render(<CausalBranchesView data={BRANCHES} canFlag={true} />);
      fireEvent.click(getByText('Show all topics'));
      await expectNoA11yViolations(container);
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
