# Reconciliation: `feat/co-instructors` ↔ `feat/topic-heatmap-demo`

Ready-to-apply resolutions for merging the two lines into `main`. Recommended order:
**`feat/co-instructors` → `main` first, then this branch** (its `instructor`/`gsi`
model is foundational — e.g. P-P-4.1's "GSI view" rides it). A trial merge produced
**5 conflicts**; `routes.py` and `exam.ts` auto-merged clean. Migration numbers are
already de-conflicted (ours renumbered to 032–034).

Apply each below, then: `pytest tests/` · `tsc --noEmit` · `vitest run`.

---

## 1. `backend/db/*` — migrations (no conflict, both kept)
Both sets coexist after our renumber:
`030_course_member`, `031_material_sort_order` (theirs) · `032_topic_flag`,
`033_deadline_digest`, `034_scheduled_notice` (ours). Nothing to resolve.

## 2. `backend/app/main.py` — keep BOTH migration blocks in sequence
Resolve the conflict by keeping theirs then ours, in number order:
```
029_integrity_flags
030_course_member          (theirs)
031_material_sort_order    (theirs)
032_topic_flag             (ours)
033_deadline_digest        (ours)
034_scheduled_notice       (ours)
```
Each is a standalone `if migration_0NN.exists(): …` block — just concatenate both
sides' blocks between `029` and `conn.commit()`. All idempotent.

## 3. `backend/app/http_app.py`, `routes.py`, frontend `CourseDetail.tsx` / `GradeView.tsx` / `exam.ts`
**Additive — keep both sides.** The conflicts are overlapping edits to the same
import lines / adjacent endpoint or UI blocks, not competing logic:
- Import lines (e.g. GradeView): keep both sets of imports —
  ours `getDeadlineDigest`, `updateAssignmentSettings`, `orderSessionsLowestFirst`;
  theirs `QuestionSource`, `QuestionSourceLine`.
- Endpoints/route consts/handlers: keep both; they register distinct paths.
- No shared function is rewritten by both — accept each side's additions.

## 4. `frontend/src/pages/student/TakeExam.tsx` — the only judgment call (2 hunks)

### 4a. Import line (lines ~4) — merge the icon lists
Keep every icon from both sides, e.g.:
```tsx
import { Send, Loader2, CheckCircle, ChevronLeft, ChevronRight, Clock, Mic, Volume2,
  VolumeX, BookOpen, MessageSquare, AlertTriangle, ShieldAlert } from 'lucide-react';
```
(`AlertTriangle` = ours, for the away-notice; `ShieldAlert` = theirs, for lockdown.)

### 4b. The exam overlay (lines ~1781) — two "you left the exam" features overlap
Both render a full-screen overlay in the same slot:
- **theirs** `lockViolation` — lockdown proctoring; active when
  `lockdown = !preview && !isDemo && !isPractice` (i.e. every **graded** exam).
- **ours** `showAwayNotice` (S-C-4.1) — non-punitive detect-and-flag notice.

They must not stack. Resolution: **keep theirs as-is; gate ours with `!lockdown`**, so
the away-notice shows only on **practice** (where there's no lockdown), and lockdown's
overlay is the sole one in graded exams. Replace the whole conflict block with:

```tsx
  return (
    <div className="max-w-7xl mx-auto flex flex-col min-h-[80vh]">
      {/* Lockdown-mode violation overlay (co-instructors): graded exams only. */}
      {lockViolation && (
        <div role="alertdialog" aria-modal="true" className="fixed inset-0 z-[100] bg-navy/95 flex items-center justify-center p-6">
          <div className="bg-white rounded-xl max-w-md w-full p-6 text-center shadow-xl">
            <ShieldAlert className="w-10 h-10 text-red-600 mx-auto mb-3" />
            <h2 className="text-lg font-semibold text-ink mb-2">
              {lockViolation === 'tab' ? 'You left the exam window' : 'This exam must stay full-screen'}
            </h2>
            <p className="text-sm text-ink-light mb-4">
              {lockViolations > 0
                ? <>This has been recorded and is visible to your instructor ({lockViolations} {lockViolations === 1 ? 'time' : 'times'} so far). The timer is still running.</>
                : <>Return to full-screen to continue. The timer is running.</>}
            </p>
            <button onClick={returnToExam} className="px-4 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy/90">
              Return to {typeLower}
            </button>
          </div>
        </div>
      )}
      {/* Non-punitive "you left" notice (S-C-4.1): practice only — in graded exams the
          lockdown overlay above supersedes it (!lockdown keeps the two from stacking). */}
      {showAwayNotice && !lockdown && !preview && !isDemo && (
        <div className="fixed inset-0 z-50 bg-navy/80 backdrop-blur-sm flex items-center justify-center p-4"
             role="alertdialog" aria-modal="true" aria-labelledby="away-title">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6 text-center">
            <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
            <h2 id="away-title" className="text-lg font-bold text-gray-900 mb-2">You left the exam</h2>
            <p className="text-sm text-gray-600 mb-1">
              Switching away from this tab during a check is recorded for your instructor.
              Your answers are safe — please stay on this page until you finish.
            </p>
            {awayCountRef.current > 1 && (
              <p className="text-xs text-amber-700 mb-1">This has happened {awayCountRef.current} times.</p>
            )}
            <button
              onClick={() => setShowAwayNotice(false)}
              className="mt-4 inline-flex items-center justify-center px-5 py-2 bg-navy text-white rounded-lg text-sm font-medium hover:bg-navy/90">
              Return to exam
            </button>
          </div>
        </div>
      )}
      {preview && (
```
…then continue with the existing `{preview && ( … )}` banner and the rest of the
render (unchanged on both sides below this point).

The only new cross-reference is `!lockdown` in our condition; `lockdown`, `typeLower`,
`lockViolation(s)`, and `returnToExam` all come in from their side.

---

## Follow-up (not blocking the merge)
Our integrity effect also logs `tab_hidden` / `fullscreen_exit` via
`recordIntegrityEvent`, which overlaps with lockdown's own violation logging in graded
exams. It's harmless (both are detect-and-flag) but double-counts those two event
types. Decide later whether to suppress our tab/fullscreen logging when `lockdown` is
true (keep paste/copy/context/navigate_away, which lockdown doesn't cover) — a one-line
guard in the integrity `useEffect`, out of scope for the merge itself.
