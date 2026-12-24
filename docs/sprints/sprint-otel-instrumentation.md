# Sprint — OpenTelemetry instrumentation of the user journeys

**Goal.** Make every user journey in **OralExam** and **Epistemy+** observable as a
distributed trace: a single root span per journey, child spans for each meaningful
step, W3C trace context propagated browser → API → LLM/DB/S3, so we can answer
"where did this exam slow down / fail?" from one trace instead of substring-matching
plain-text logs.

**Why now.** Current state (docs/BACKLOG.md → Observability): one CloudWatch log
group, no structured logs, no traces, no spans, no correlation across the request
path. On 2026-09-18 an invalid LLM key degraded grading for hours while the app
returned HTTP 200s and nothing surfaced it. A trace with an `ERROR`-status
`gen_ai` span on every grading call would have made that one query, not a forensic
log dig.

---

## 0. Standard we conform to (read first)

OpenTelemetry Tracing specification + Semantic Conventions. The vocabulary below is
the spec's and we use it exactly:

- **Trace** — the end-to-end path of one request/journey; every span in it shares one
  `trace_id`.
- **Root span** — the initiating span: has a `trace_id` but **no `parent_id`**. One
  per journey. All other spans in the journey are descendants.
- **Span** — a unit of work: `name`, parent span id, start/end timestamps, span
  context, attributes, events, links, status.
- **Span context** (immutable, propagated): `trace_id`, `span_id`, **trace flags**
  (incl. sampled bit), **trace state** (vendor k/v).
- **Span kind** — exactly one of `SERVER` (incoming sync call), `CLIENT` (outgoing
  sync call), `INTERNAL` (no process boundary), `PRODUCER` (enqueues async work),
  `CONSUMER` (processes enqueued work). We assign kind deliberately per span below.
- **Span status** — `UNSET` (default), `OK` (explicitly marked error-free), `ERROR`
  (record `exception` event + set status on any caught failure).
- **Span events** — timestamped annotations for singular moments (e.g.
  `exception`, `student.clarify_requested`). Use an event when the *timestamp*
  matters; otherwise prefer an attribute.
- **Span links** — causal association across traces; used for async fan-out where a
  parent/child relationship can't be expressed (chunk upload → later transcription).
- **Context propagation** — default **W3C Trace Context** (`traceparent` /
  `tracestate` headers) + W3C Baggage. The browser root span's context travels on
  the fetch headers so backend `SERVER` spans join the same trace.

**Semantic conventions we adopt:**
- Resource: `service.name`, `service.namespace` (`epistemy`), `service.version`
  (git sha), `deployment.environment.name` (`dev`/`prod`).
- HTTP (stable): `http.request.method`, `url.path`, `http.response.status_code`,
  `server.address`. Supplied by auto-instrumentation.
- GenAI (experimental, pin the semconv version): `gen_ai.operation.name`,
  `gen_ai.system` (`aws.bedrock`), `gen_ai.request.model`,
  `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`,
  `gen_ai.response.finish_reasons`. Applied to every Bedrock call.
- Custom domain namespace `epistemy.*` for low-cardinality business attributes
  (`epistemy.role`, `epistemy.course.id`, `epistemy.exam.id`, `epistemy.turn.index`,
  `epistemy.question.topic`). **IDs only — never free text.**

**Hard privacy rule (gates every task).** No PII and no model input/output text in
span attributes or names: no student answer text, no transcript, no email, no name,
no raw question prompt. Those are redacted at the span-processor level. Span *names*
are low-cardinality (no IDs interpolated) — IDs go in attributes. This is both an
OTel best practice (cardinality) and a privacy requirement.

---

## 1. Trace topology — the roots and spans

### OralExam (4 journeys)

```
ROOT  professor.course_setup                    (SERVER)
├─ syllabus.upload                              (INTERNAL → CLIENT s3 presign+PUT)
├─ schedule.generate                            (INTERNAL, child gen_ai CLIENT)
├─ materials.upload                             (INTERNAL → CLIENT s3)
└─ concept_graph.build                          (INTERNAL, child gen_ai CLIENT, db CLIENT)

ROOT  professor.create_assignment               (SERVER)
├─ topics.select                                (INTERNAL)
├─ questions.generate                           (INTERNAL, child gen_ai CLIENT)
├─ questions.edit                               (INTERNAL)           [event per edit]
├─ assignment.publish                           (INTERNAL, db CLIENT)
└─ notifications.enqueue                         (PRODUCER)  ──link──▶ scheduler

ROOT  student.exam_session                       (SERVER, long-lived)
├─ exam.start                                   (INTERNAL)
├─ exam.turn   (repeated, epistemy.turn.index)  (INTERNAL)
│  ├─ question.render                           (INTERNAL)
│  ├─ answer.capture                            (INTERNAL; STT; state events)
│  ├─ clarify.request                           (INTERNAL)   [event: optional]
│  └─ answer.score                              (INTERNAL, child gen_ai CLIENT)
├─ exam.submit                                  (INTERNAL)
├─ score.compute                                (INTERNAL, db CLIENT)
└─ results.render                               (INTERNAL)

ROOT  professor.review                           (SERVER)
├─ completion.notification.consume              (CONSUMER) ◀─link── scheduler
├─ class_performance.aggregate                  (INTERNAL, db CLIENT)
├─ subtopic.drilldown                           (INTERNAL)
└─ recommendation.generate                      (INTERNAL, child gen_ai CLIENT)
```

### Epistemy+ (4 journeys)

```
ROOT  plus.exam_day                              (SERVER, long-lived)
├─ consent.capture                              (INTERNAL)
├─ recording.chunk.upload  (repeated)            (PRODUCER → CLIENT s3)  ──link──▶ pipeline
├─ recording.finalize                           (INTERNAL, db CLIENT)
└─ recording.resume                             (INTERNAL)             [only on resume]

ROOT  plus.transcription.pipeline                (CONSUMER root) ◀─link── exam_day
├─ transcribe.exam                              (INTERNAL)
│  └─ transcribe.segment  (repeated)             (INTERNAL, child model CLIENT)
├─ speaker.diarize                              (INTERNAL)
└─ accuracy.report                              (INTERNAL)   [attrs: recall, gate pass]

ROOT  plus.review                                (SERVER)
├─ review.load                                  (INTERNAL, db CLIENT)
├─ suggestions.generate                         (INTERNAL, child gen_ai CLIENT; grounded)
├─ second_pass.diff                             (INTERNAL)
└─ reveal_when_graded                           (INTERNAL)

ROOT  plus.bakeoff                                (INTERNAL root; offline eval job)
├─ bakeoff.case   (repeated, per case)           (INTERNAL, child model CLIENT)
└─ accuracy.gate                                 (INTERNAL)  [attr: epistemy.gate.threshold=0.95]
```

Rule of thumb for assigning kind: anything crossing the process boundary inbound =
`SERVER`; a call we make out to Bedrock/S3/RDS = `CLIENT`; our own orchestration =
`INTERNAL`; enqueue = `PRODUCER`; dequeue/handler = `CONSUMER`. Async hops
(enqueue→scheduler→consume, chunk→pipeline) are joined with **span links**, not
parent/child, because the consumer can start long after the producer span ended.

---

## 2. Tasks

Priorities: **P0** = foundation + the two highest-value journeys (student exam,
transcription pipeline); **P1** = remaining journeys + dashboards; **P2** = polish.

| ID | Area | Pri | Work | Acceptance |
|----|------|-----|------|------------|
| **OT-00** | Foundation / backend | P0 | Add OTel Python SDK + OTLP exporter. Packages: `opentelemetry-sdk`, `opentelemetry-exporter-otlp`, auto-instrumentation for `fastapi`, `httpx`/`requests`, `psycopg2`, `botocore`. Configure `TracerProvider`, `Resource` (service.name/version/env), `BatchSpanProcessor`, W3C `TraceContextTextMapPropagator`. | A request to any route emits a `SERVER` root span with correct resource attrs; `trace_id` visible end-to-end; outbound Bedrock/S3/RDS appear as `CLIENT` child spans automatically. |
| **OT-01** | Foundation / collector | P0 | Stand up an **ADOT Collector** sidecar/task in `epistemy-dev` (otlp receiver → batch → exporter to chosen backend: Tempo/Honeycomb/X-Ray). Wire `OTEL_EXPORTER_OTLP_ENDPOINT` via task-def env; sampling config (parent-based, tail-sample errors + slow). | Traces land in the backend UI from the deployed service; sampling keeps 100% of error/slow traces, head-samples the rest. Infra-only; no app change. |
| **OT-02** | Foundation / privacy | P0 | Span processor that redacts: drops any attribute not on an allowlist, removes free-text, strips PII. Shared helper `start_journey_span(name, kind, **attrs)` that enforces the `epistemy.*` allowlist and sets status/exception on error. | Unit test proves answer text / email / transcript never reach an exported span; a raised exception sets `ERROR` status + an `exception` event. |
| **OT-03** | Foundation / frontend | P0 | Add OTel Web SDK: `@opentelemetry/sdk-trace-web`, `instrumentation-fetch`, `instrumentation-document-load`, `instrumentation-user-interaction`, `exporter-trace-otlp-http`, `context-zone`. Set `propagateTraceHeaderCorsUrls` to the API origin so `traceparent` flows to the backend. | A browser click that calls the API produces a frontend root span whose `trace_id` matches the backend `SERVER` span — one joined trace across the boundary. |
| **OT-04** | GenAI spans | P0 | Wrap every `bedrock_helper` call in a `gen_ai` CLIENT span with `gen_ai.system=aws.bedrock`, request model, token usage, finish reasons; `ERROR` status on failure (would have caught 2026-09-18). | Every LLM call is a child span with GenAI semconv attrs + token counts; a forced key failure yields an `ERROR` span. Pin semconv version in a constant. |
| **OT-05** | OralExam journey | P0 | Instrument **`student.exam_session`** root + children (`exam.start`, per-`exam.turn` with `question.render`/`answer.capture`/`answer.score`, `exam.submit`, `score.compute`). State transitions (listening→processing→speaking) as span events. Clarify as an optional event. | A completed exam renders as one trace: root + N turn subtrees; turn latency and per-answer `answer.score` latency are directly readable. |
| **OT-06** | Epistemy+ journey | P0 | Instrument **`plus.transcription.pipeline`** root + `transcribe.exam`→per-`transcribe.segment`, `speaker.diarize`, `accuracy.report` (recall + gate attrs). Join to `plus.exam_day` chunk uploads via **span links**. | Pipeline trace shows per-segment model latency and the accuracy gate result; link from the originating recording resolves in the UI. |
| **OT-07** | OralExam journey | P1 | Instrument `professor.course_setup` (syllabus→schedule→materials→concept_graph) with its gen_ai + s3 children. | Setup journey is one trace; `schedule.generate` and `concept_graph.build` LLM latencies visible. |
| **OT-08** | OralExam journey | P1 | Instrument `professor.create_assignment` (topics→questions.generate→edits→publish→notifications.enqueue PRODUCER). | Publish journey traced; enqueue emits a `PRODUCER` span that links forward to the scheduler. |
| **OT-09** | OralExam journey | P1 | Instrument `professor.review` (`completion.notification.consume` CONSUMER, aggregate, drilldown, `recommendation.generate`). | Review journey traced end-to-end; CONSUMER span links back to the scheduler PRODUCER span. |
| **OT-10** | Epistemy+ journey | P1 | Instrument `plus.exam_day` (consent, chunk upload PRODUCER→s3, finalize, resume) and `plus.review` (load, grounded suggestions, second_pass.diff, reveal_when_graded). | Exam-day + review journeys traced; chunk uploads link forward to the pipeline. |
| **OT-11** | Epistemy+ journey | P1 | Instrument `plus.bakeoff` offline eval as an `INTERNAL` root with per-`bakeoff.case` children and `accuracy.gate` (threshold 0.95 attr). | Each bakeoff run is one trace; gate pass/fail and per-case model latency are queryable. |
| **OT-12** | Dashboards / SLO | P1 | Service map + latency dashboards per journey; SLOs: exam-turn p95, `answer.score` p95, pipeline-per-minute-of-audio; alerts on `ERROR`-status `gen_ai` spans and journey error rate (closes the 2026-09-18 gap properly). | Dashboard per product; alert fires on a synthetic LLM failure within minutes. |
| **OT-13** | Correlation | P1 | Inject `trace_id` into the existing structured log lines (BACKLOG item #4 pairs with this) so logs ↔ traces cross-link. | Any log line carries the active `trace_id`; backend UI jumps log↔trace. |
| **OT-14** | Load shedding | P2 | Tune tail-based sampling + attribute limits for cost; document retention. | Error/slow traces 100% retained; cost within budget; runbook written. |

**Sprint commit line:** OT-00..OT-06 (foundation + both P0 journeys + GenAI +
privacy). OT-07..OT-13 are the fast-follow; OT-14 is stretch.

**Sequencing:** OT-00 → OT-01/OT-02/OT-03 (parallel) → OT-04 → OT-05 & OT-06
(parallel, different products) → journeys OT-07..OT-11 (parallel) → OT-12/OT-13.

**Test strategy:** `InMemorySpanExporter` in unit tests assert span name, kind,
status, parent/child shape, and the attribute allowlist (OT-02) per journey. One
e2e per product walks the journey and asserts a single `trace_id` with the expected
root + child set.
