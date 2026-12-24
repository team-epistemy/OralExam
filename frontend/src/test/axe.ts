// Shared axe-core harness for the WCAG 2.1 AA gate (sprint task A11Y-00).
//
// axe runs inside jsdom, so this gate enforces the *structural* WCAG A/AA rules:
// names/roles/values, form labels, image alternatives, list/table semantics, ARIA
// validity, etc. It deliberately does NOT cover color-contrast (1.4.3 / 1.4.11):
// jsdom has no layout or paint, so axe cannot measure rendered colors and reports
// contrast as "incomplete" rather than a violation. Contrast lives in A11Y-01
// (GL-02 / GL-03) with tooling that renders in a real browser.
import * as axe from 'axe-core';

// WCAG 2.0 + 2.1, levels A and AA — the conformance target in the test matrix.
const WCAG_21_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export async function findA11yViolations(container: Element): Promise<axe.Result[]> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: WCAG_21_AA_TAGS },
  });
  return results.violations;
}

function formatViolations(violations: axe.Result[]): string {
  return violations
    .map((v) => {
      const nodes = v.nodes
        .map((n) => `      • ${n.target.join(' ')}\n        ${(n.failureSummary ?? '').replace(/\n/g, '\n        ')}`)
        .join('\n');
      return `  [${v.impact ?? 'n/a'}] ${v.id} — ${v.help}\n    ${v.helpUrl}\n${nodes}`;
    })
    .join('\n\n');
}

// Throws (failing the test) with a readable, actionable report when any node in
// `container` violates a WCAG 2.1 AA rule.
export async function expectNoA11yViolations(container: Element): Promise<void> {
  const violations = await findA11yViolations(container);
  if (violations.length > 0) {
    throw new Error(
      `axe-core found ${violations.length} WCAG 2.1 AA violation(s):\n\n${formatViolations(violations)}\n`,
    );
  }
}
