# Sprint — Accessibility conformance (WCAG 2.1 AA)

**Goal.** Bring OralExam to **WCAG 2.1 AA** and pass the 36 test cases in
"Epistemy WCAG 2.1 AA test cases.xlsx" (P0 22 · P1 11 · P2 3), plus the three
*beyond-WCAG* equal-access requirements the test matrix calls out (non-speech
onboarding, typed-answer exam path, no auto-penalty for atypical patterns).

**Scope note.** This is a *build/remediation* sprint — the 36 cases are the
acceptance tests, not the work items. One sprint cannot land all 36 responsibly:
the committed scope is the **22 P0 cases + the CI gate**; P1 is fast-follow, P2 is
backlog. Each task below cites the case IDs and WCAG success criteria it satisfies,
and is "done" when those cases move from **Not run → Pass**.

**Source of truth.** The test matrix stays the tracker — update its Status column
(Not run / Pass / Fail) as each case is executed, run per route and per UI state.

---

## 0. Standard & method

WCAG 2.1 Level AA. Method mix from the matrix: **Automated** (axe-core in CI) for
breadth, **Manual** for keyboard/screen-reader/zoom, **Manual + axe** where both
apply. Screen readers: VoiceOver (Safari) + NVDA (Firefox/Chrome). Voice control:
macOS Voice Control. Three cases are explicitly **Beyond WCAG** (equal-access) and
are product features, not CSS fixes: ON-06, EX-08, IN-02 (and the human-review legs
of ON-/IN-).

---

## 1. Tasks

### Foundation — applies to every page (unblocks the rest)

| ID | Pri | Work | Satisfies (case · WCAG) | Done when |
|----|-----|------|--------------------------|-----------|
| **A11Y-00** | P0 | **axe-core in CI** on every route + key UI states (logged-out, mid-exam, results, graph open, modal open). Fail the build on any WCAG 2.0/2.1 A/AA violation. | GL-01 · multiple | axe runs in CI, zero violations across the route/state matrix; gate is required. |
| **A11Y-01** | P0 | **Color & contrast tokens.** Audit text (≥4.5:1, ≥3:1 large), and non-text — buttons, inputs, **focus rings**, chart/gauge parts (≥3:1). Fix tokens in `index.css` (navy/gold/parchment ramp). Ensure nothing relies on color alone. | GL-02, GL-03, VZ-02 · 1.4.3, 1.4.11, 1.4.1 | Contrast measured on every token pairing; grayscale pass shows no color-only info. |
| **A11Y-02** | P0 | **Visible focus indicator** everywhere (`:focus-visible`), never removed; logical tab order; skip-link to main; landmarks (`header/nav/main`), unique page `<title>`s, heading order, `lang`. | GL-04, GL-08 · 2.4.7, 2.4.1, 2.4.2, 2.4.6, 3.1.1, 1.3.1 | Tab through every page: focus always visible; skip link works; axe landmark/heading checks pass. |
| **A11Y-03** | P1 | **Reflow & zoom.** 320px viewport reflows without 2-D scroll; text to 200% + text-spacing overrides with no clipping/overlap. | GL-05, GL-06 · 1.4.10, 1.4.4, 1.4.12 | Both conditions verified on each page; wide content scrolls in its own container only. |
| **A11Y-04** | P2 | Orientation (portrait/landscape both work); no unexpected context change on focus/select. | GL-07, GL-09 · 1.3.4, 3.2.1, 3.2.2 | Rotate + focus/change selects: no breakage, no auto-navigation. |

### Onboarding

| ID | Pri | Work | Satisfies | Done when |
|----|-----|------|-----------|-----------|
| **A11Y-05** | P0 | Keyboard-operable sign-up/login — no traps, logical order. | ON-01 · 2.1.1, 2.1.2, 2.4.3 | Full signup+login by keyboard only. |
| **A11Y-06** | P0 | Accessible form errors: identified in text, tied to the field, suggest a fix; empty + invalid cases. | ON-03 · 3.3.1, 3.3.3 | Error text programmatically associated; announced by SR. |
| **A11Y-07** | P0 | **Mic/camera permission denial** → announced text error + recovery steps; user never stuck (`role=alert`/live region). | ON-04 · 3.3.1, 3.3.3, 4.1.3 | Deny permission: recovery path announced and usable. |
| **A11Y-08** | P0 | **Voice-profile recording** a11y: labeled start/stop/retry; recording state + completion announced; keyboard + SR operable. | ON-05 · 2.1.1, 4.1.2, 4.1.3 | Record a profile with keyboard + SR start to finish. |
| **A11Y-09** | P0 | **Beyond-WCAG: non-speech onboarding path** — alternative identity verification when a user cannot produce speech. (Product feature.) | ON-06 · equal access | A documented, working non-speech route to complete identity verification. |
| **A11Y-10** | P1 | Programmatic labels + correct `autocomplete` on name/email; browser autofill + SR. | ON-02 · 1.3.1, 1.3.5, 3.3.2 | axe + SR confirm label + autocomplete per field. |

### Oral exam (the core surface — most P0s live here)

| ID | Pri | Work | Satisfies | Done when |
|----|-----|------|-----------|-----------|
| **A11Y-11** | P0 | **Full exam by keyboard** — every turn, button, submission; no mouse. | EX-01 · 2.1.1, 2.1.2 | Complete an exam keyboard-only. |
| **A11Y-12** | P0 | **Question text parity** — the spoken examiner question is visible on screen and readable by SR; a text transcript equivalent for audio. | EX-02 · 1.1.1, 1.2.1 | Question text present + SR-readable for every turn. |
| **A11Y-13** | P0 | **Examiner-audio controls** — play/pause/stop/mute/replay by keyboard; audio can be silenced independently; autoplay can be turned off; voice doesn't drown the SR. | EX-03, EX-04 · 1.4.2, 2.1.1 | Controls keyboard-operable; VoiceOver + NVDA both audible over examiner voice; autoplay-off setting honored. |
| **A11Y-14** | P0 | **State changes in text + announced** (listening/processing/speaking) via live region, **without moving focus**. | EX-05 · 4.1.3, 1.4.1 | Each state change announced; focus stays put; state shown in text + not color-only. |
| **A11Y-15** | P0 | **Timing accommodations** — warn before a timed response/session limit; allow turn off / adjust / extend; honor instructor-set accommodations; long mid-answer silence doesn't end the turn without warning (adjustable for slower speakers). | EX-06, EX-07 · 2.2.1 | Limits are adjustable/extendable; silence doesn't silently end a turn; instructor accommodations applied. |
| **A11Y-16** | P0 | **Beyond-WCAG: typed-answer exam path** — complete + score a full exam by typed text instead of speech, with equivalent rigor (Deaf / speech-disabled students). (Product feature.) | EX-08 · equal access | A typed-input exam mode produces an equivalently-scored result. |
| **A11Y-17** | P0 | **Review-before-submit** — user can review, confirm, or reverse before final submission. | EX-11 · 3.3.4 | Final submit has a reversible review/confirm step. |
| **A11Y-18** | P1 | Voice-control activation: accessible names contain the visible button text. | EX-09 · 2.5.3 | macOS Voice Control activates each button by its visible label. |
| **A11Y-19** | P2 | Record-button drag-off cancels/undoes the action (pointer cancellation). | EX-10 · 2.5.2 | Press-drag-away-release cancels the recording action. |

### Visuals — gauge & concept graph

| ID | Pri | Work | Satisfies | Done when |
|----|-----|------|-----------|-----------|
| **A11Y-20** | P0 | **EDS arc gauge as text** — score, scale, and meaning available to SR (not an image-only dial). | VZ-01 · 1.1.1, 1.3.1 | SR reads score + scale + interpretation. |
| **A11Y-21** | P0 | **Concept graph text equivalent** — a list/table giving the same nodes, links, and scores. | VZ-03 · 1.1.1, 1.3.1 | A table view conveys the full graph content. |
| **A11Y-22** | P0 | **Keyboard graph operation** — pan, zoom, curation without drag or multi-finger gestures (single-pointer + keyboard alternatives). | VZ-04 · 2.1.1, 2.5.1 | All graph actions work keyboard-only. |
| **A11Y-23** | P1 | Graph tooltips: dismissable, hoverable, persistent (1.4.13). | VZ-05 · 1.4.13 | Tooltip can be dismissed/hovered/stays. |
| **A11Y-24** | P1 | Motion: >5s animations (speaking/transitions) can be paused; nothing flashes >3×/s; honor `prefers-reduced-motion`. | VZ-06 · 2.2.2, 2.3.1 | Long motion pausable; no flash threshold; reduced-motion respected. |

### Integrity (equal-access, bias-sensitive)

| ID | Pri | Work | Satisfies | Done when |
|----|-----|------|-----------|-----------|
| **A11Y-25** | P0 | **Speaker-verification failure UX** — announced message explaining next steps + offering human review. | IN-01 · 3.3.1, 4.1.3 (+ beyond-WCAG human review) | Failure announced with a human-review path. |
| **A11Y-26** | P0 | **Beyond-WCAG: no auto-penalty for atypical patterns** — atypical gaze/movement/speech routes to human review, never auto-penalizes (disability-bias guard in voice/video signals). (Product + policy.) | IN-02 · equal access | Flags go to human review; no automatic score penalty; documented. |

### Instructor

| ID | Pri | Work | Satisfies | Done when |
|----|-----|------|-----------|-----------|
| **A11Y-27** | P1 | Instructor case/question-set creation keyboard-operable incl. dialogs + Case Studio. | IS-01 · 2.1.1, 2.4.3 | Whole authoring flow keyboard-only. |
| **A11Y-28** | P1 | **Modal focus management** — focus moves in, is trapped, Esc closes, focus returns to trigger (every dialog). | IS-02 · 2.1.2, 2.4.3, 4.1.2 | Each modal passes the open/trap/Esc/return cycle. |

---

## 2. Sprint plan

**Committed (this sprint):** all **P0** — A11Y-00, 01, 02, 05, 06, 07, 08, 09, 11,
12, 13, 14, 15, 16, 17, 20, 21, 22, 25, 26. These are the 22 P0 matrix cases + the
CI gate. The three beyond-WCAG features (A11Y-09, 16, 26) are the heaviest and
should be scoped early — they are product work, not markup fixes.

**Fast-follow (P1):** A11Y-03, 10, 18, 23, 24, 27, 28.
**Backlog (P2):** A11Y-04, 19.

**Sequencing:** A11Y-00/01/02 first (foundation unblocks everything and catches the
bulk of GL cases in CI) → exam surface (A11Y-11..17, highest user impact) in
parallel with onboarding (A11Y-05..10) → visuals (A11Y-20..24) → integrity +
instructor. Land the three beyond-WCAG features as their own tracked stories because
they cross into product/policy, not just front-end.

**Definition of done (per task):** the cited matrix case(s) run on every relevant
route/state and move to **Pass**; axe is clean where the method is automated; SR
verified on VoiceOver **and** NVDA where a screen reader is in the steps.
