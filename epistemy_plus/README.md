# Epistemy+ — pharmacy oral-exam pilot

A shadow-mode pilot: the professor examines and grades as usual; Epistemy+ records,
transcribes and rubric-scores alongside. Shadow mode first because a bug must never
affect a grade; the live flow (timer, quick score, final review) ships in the same
build and is switched on once the shadow results hold up.

Source of truth for scope and dates: *Epistemy+ pilot build: sprint plan* (Google Doc).
This package is the pilot's new backend logic; it lives on branch
`feat/epistemy-plus-pilot`, cut from `main`.

## Pilot-ready means
- **Never loses an exam** — audio saved on device first, then chunk-uploaded; a dropped connection costs nothing.
- **Hears the room** — drug names right, professor vs student told apart on one mic.
- **Covers the day** — one professor runs ~200 students at ~2 min each, one tap between.
- **Professor decides** — scores first, sees suggestions-with-quotes second, signs off every score.
- **Respects students** — consent recorded before the mic opens; data deletable on request.

## Reuse vs build
| Part | Reuse from Epistemy | New for the pilot |
|---|---|---|
| App | React/Vite front end, demo screens | Class list, consent, saved exams, crash recovery |
| Audio | — | On-device recording, chunked upload, per-answer playback |
| Speech | Professor-voice speaker verification | Medical speech model, drug list, second pass |
| Scoring | Rubric scoring on Vertex/Gemini (`bedrock_helper`) | Pharmacy rubric, quote check, professor-first review |
| Platform | Cloud Run, Postgres, `storage/s3_client` presign | Sign-in, access rules, audit log, deletion |

Not in the pilot (deliberately left out to reduce exam-day failure modes): Neo4j,
Qdrant, voice output, EDS scoring, question generation, LMS/SSO, analytics dashboard,
the AI examiner.

## Sprint plan → build tasks
- **Sprint 0 (decisions/research, not code):** speech-model bake-off on 20 mock recordings, get rubric/drug-list/exam-date from the professor, GCP staging+prod, university data agreement. **These gate the model-specific build.**
- **Sprint 1 — record & transcribe:** professor sign-in + class list, consent gate, device-first recording + chunked upload + crash recovery, live transcript behind a swappable adapter, professor-voice speaker split, drug-name/speaker error script.
- **Sprint 2 — exam day:** question/timer/quick-score/Next in the app, background processing, shadow mode (hide AI until grades in), second pass that never corrects a student.
- **Sprint 3 — score/review/sign-off:** rubric scoring with exact-quote gate, final review (transcript+audio+score+sign-off), feedback export, access rules + audit log + deletion.
- **Sprint 4 — rehearse & harden:** 200-exam replay at pace, dress rehearsal, fix-to-gate only, backup/restore, exam-day kit.

## Go/no-go gates (reset after Sprint 0 recordings)
no audio lost · ≥95% drug names after second pass · 0 student answers "corrected" ·
≥95% words to the right speaker · 0 suggestions without a matching quote ·
≤24s between students · 100% consent + one proven deletion.

## What's built here so far (unblocked by Sprint 0)
- `recording.py` — the **never-loses-an-exam** core: a chunk manifest + reconciliation
  (`missing`, `is_complete`, `plan_resume`) that guarantees crash recovery re-uploads
  exactly the gaps. Pure, unit-tested. Backs the chunked-upload + presign IO shell.
- `transcription.py` — the **swappable transcription adapter** (`Transcriber` protocol,
  `get_transcriber` registry, drug-list biasing, professor/student speaker roles) so the
  Sprint-0 bake-off winner plugs in with no caller changes. Pure, unit-tested, no vendor SDK.

Next unblocked slices: the chunked-upload IO shell (presign per chunk + `ack`/finalize
endpoints, reusing `storage/s3_client`) and the device recorder (MediaRecorder →
IndexedDB → resumable upload).
