# Using the OpenTelemetry tracing — a team guide

How to actually *see* and *use* the traces the instrumentation produces. Dev
exports to **AWS X-Ray** (via the ADOT collector sidecar). This is the
day-to-day reference; the visual schematic is the companion overview.

---

## Where to look

- **Admin dashboard → Traces** *(easiest)*: in the app at **`/admin/traces`**
  (platform_admin). No AWS login — filter, search, and drill into span trees right
  in the product. See the next section.
- **X-Ray console** *(power / raw)*: CloudWatch → **X-Ray traces** → *Traces* and
  *Service map*. Needs AWS access. Service is **`epistemy-oralexam`** (dev,
  us-west-2). Best for the service map + ad-hoc filter expressions.
- **CloudWatch dashboard** (golden signals): dashboard **`epistemy-m3-dev-observability`**
  — ALB p95 latency, 5XX, requests, healthy hosts.
- **Alarms**: `epistemy-m3-dev-latency-p95-high`, `epistemy-m3-dev-5xx-high`.
- **CLI**: read-only `aws xray` recipes (bottom of this doc) — for scripts/CI.

---

## In the admin dashboard — no AWS needed

Most investigation now happens in the app at **`/admin/traces`** (platform_admin
only). The page calls the backend, which reads X-Ray with the task role — so an
admin needs **only their app login**, not AWS console access.

- **Quick filters**: **All · Errors · Slow (>3s)** across a **15m / 1h / 6h / 24h**
  window. "Errors" surfaces faulted `gen_ai` / grading spans; "Slow" the laggy
  journeys.
- **Search one session**: type an `epistemy.session.id` into the search box to
  pull up exactly one student's exam (backed by the indexed X-Ray annotation —
  see "Make attributes searchable").
- **Trace list**: each row is method · route · HTTP status · duration, with a red
  dot on a faulted trace, newest first.
- **Expand → span tree**: click a row to render the tree
  (`SERVER → exam.turn → chat <model> …`) with durations, and any faulted span's
  **provider error message surfaced inline**.

**Typical flow:** set **Errors** → expand a red row → read the `gen_ai` span's
message (e.g. the LLM provider error). Or **Slow** → expand → see which child
span ate the time. Reach for the X-Ray console only when you want the service map
or a filter expression the UI doesn't expose.

Backend: `GET /api/admin/traces?window=&filter=&session=` and
`GET /api/admin/traces/{id}` (`_register_admin_traces` in `http_app.py`),
platform_admin-gated, reading X-Ray via the task role.

---

## What a trace looks like

One **root span per journey**, child spans per step, the LLM call as a `gen_ai`
span, DB/S3 as CLIENT spans. Example — a student answering a question:

```
epistemy-oralexam                    SERVER   ← the request
└─ exam.turn                         INTERNAL ← the journey step
   ├─ chat <model>                   CLIENT   ← the Bedrock/Anthropic grading call (gen_ai)
   └─ epistemy@…rds…                 CLIENT   ← Postgres queries
```

Span names you'll see (low-cardinality — IDs are in attributes, not the name):

| Journey | Root span | Key child spans |
|---|---|---|
| Student exam | `student.exam_session` | `exam.start`, `exam.turn`, `exam.submit`, `chat <model>` |
| Prof. course setup | `professor.course_setup` | `concept_graph.build`, `chat <model>` |
| Prof. create test | `professor.create_assignment` | `questions.generate` |
| Prof. review | `professor.review` | `subtopic.drilldown` |
| Epistemy+ pipeline | `plus.transcription.pipeline` | `transcribe.exam` |
| Epistemy+ exam day | `recording.chunk.upload`, `recording.finalize` | |
| Bake-off | `plus.bakeoff` | |

**Attributes on a span** (click a span → *Metadata*): `epistemy.role`,
`epistemy.session.id`, `epistemy.turn.index`, `epistemy.course.id`, and on
`gen_ai` spans `gen_ai.request.model`, `gen_ai.usage.input_tokens` /
`output_tokens`. **Never** any answer text, transcript, name, or email — those
are redacted at the source.

---

## Three things you'll do most

In the admin Traces page these are the **Errors** / **Slow** / session-search
controls. Below are the equivalent **X-Ray console** filter expressions — the
power form, for the service map or a custom query.

### 1. "Is grading failing / silently degraded?"
The highest-value query. A failing LLM call is a **faulted `gen_ai` span**, not a
silent HTTP 200.

- X-Ray → Traces → filter expression:
  ```
  service("epistemy-oralexam") { fault = true }
  ```
- Open a faulted trace, click the `chat <model>` span → the exception carries the
  exact provider message + `request_id`. Real example we hit:
  > `anthropic.BadRequestError — 400 Your credit balance is too low … (request_id: req_011Ci…)`

  That one line told us it was an account-funding issue on a specific key — not a
  code bug — in seconds. (This is the Sep-2026 "grading degraded behind 200s"
  blind spot, now closed.)

### 2. "An exam / page feels slow — where's the time going?"
- Start at the **dashboard** (`epistemy-m3-dev-observability`) → ALB **p95
  latency**. A step up after a deploy = look at traces around that time.
- In X-Ray, open a `student.exam_session` / `exam.turn` trace: the **waterfall**
  shows exactly which child ate the time — usually the `gen_ai` grading span. The
  span duration *is* the per-answer scoring latency.
- Filter to slow traces:
  ```
  service("epistemy-oralexam") { responsetime > 3 }
  ```

### 3. "Follow one student's exam end-to-end"
- Open any span of theirs, read **`epistemy.session.id`** off the metadata.
- The whole journey shares one `trace_id`; the service map + waterfall show
  start → each turn → submit. (To *search* by `session.id` rather than read it off
  a span, see "Make attributes searchable" below.)

---

## Trace ↔ logs (jump both ways)

Every CloudWatch log line carries the active trace id:

```
INFO httpx2 [trace=6b2ccf6555a0ac298a6f0fb68bd35853]: POST https://api.anthropic.com/v1/messages "HTTP/1.1 200 OK"
```

Copy the id after `trace=`, paste it into X-Ray's trace search → you're on the
exact trace for that log line (and vice-versa: a trace's id is the same value).

---

## CLI recipes (handy for scripts / CI / quick checks)

```bash
# traces in the last 10 min
aws xray get-trace-summaries --start-time $(date -v-10M +%s) --end-time $(date +%s) \
  --query 'TraceSummaries[*].{id:Id,dur:Duration,url:Http.HttpURL}' --output table

# dump one trace's span tree
aws xray batch-get-traces --trace-ids <TRACE_ID> --output json | python3 -c '
import sys,json
d=json.load(sys.stdin)
def walk(s,depth=0):
    print("  "*depth+"• "+str(s.get("name"))+("  [ERR]" if s.get("error") or s.get("fault") else ""))
    for x in s.get("subsegments",[]) or []: walk(x,depth+1)
for t in d["Traces"]:
    for seg in t["Segments"]: walk(json.loads(seg["Document"]))'
```

(All of the above read-only — safe to hand to anyone with dev read access.)

---

## Local dev

Traces only export when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (the deployed task
points it at the collector sidecar). Locally it's unset → spans are created but
not shipped, zero overhead. To eyeball spans locally, point the env at a local
collector or add a `ConsoleSpanExporter` in `configure_tracing`. Unit tests use
an `InMemorySpanExporter` (see `tests/test_otel_*`).

---

## Enhancement: make attributes searchable

Today `epistemy.*` attributes are **visible on each span** (metadata) but not
X-Ray *search* terms — X-Ray only indexes "annotations". To filter by, say,
`epistemy.session.id` or `epistemy.role`, add them to the awsxray exporter in the
collector config (`infra/ecs.py`):

```yaml
exporters:
  awsxray:
    region: us-west-2
    indexed_attributes: [epistemy.session.id, epistemy.role, epistemy.course.id]
```

Then X-Ray search supports e.g. `annotation.epistemy.session.id = "…"`. One-line
change + a provision run; do it when per-student/cohort trace search becomes a
frequent need.
