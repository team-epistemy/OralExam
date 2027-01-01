"""
Centralized constants for the Epistemy M3 platform.

All magic strings and numbers that appear across the codebase are collected here
so they can be changed in one place.
"""

# -- LLM Model IDs ------------------------------------------------------------

# Primary LLM used for concept extraction, question generation, and evaluation.
LLM_MODEL_ID = "qwen.qwen3-32b-v1:0"

# Embedding model for vector search over course chunks.
EMBED_MODEL_ID = "amazon.titan-embed-text-v2:0"

# -- Chunk Limits --------------------------------------------------------------

# Maximum chunks per material for incremental graph build, or total for full rebuild.
MAX_CHUNKS_FOR_GRAPH = 30

# Maximum number of chunks concatenated for question generation prompts.
MAX_CHUNKS_FOR_GENERATION = 15

# -- Question / Answer Limits --------------------------------------------------

# Upper bound on how many questions can be generated in a single request.
MAX_QUESTION_COUNT = 50

# Maximum character length accepted for a student answer submission.
MAX_ANSWER_LENGTH = 10000

# -- Inference Defaults --------------------------------------------------------

# Max tokens returned by the LLM for graph/question generation calls.
LLM_MAX_TOKENS_GENERATION = 4000

# Max tokens for the concept-graph extraction call. This packs concepts +
# per-concept depth-tagged question banks (up to ~7 questions each) into one
# JSON response, which for a large doc overflowed an 8000-token cap and
# truncated mid-JSON — the parse then failed and the doc got NO concepts. Sized
# well above that so the JSON completes for a full 5-20 concept extraction.
LLM_MAX_TOKENS_GRAPH = 16000

# Max tokens for short evaluation calls (Socratic answer grading).
LLM_MAX_TOKENS_EVALUATION = 500

# -- EDS Formula Weights -------------------------------------------------------

# Node coverage weight in the EDS formula.
EDS_ALPHA = 0.4

# Edge (causal link) coverage weight in the EDS formula.
EDS_BETA = 0.6

# Generativity (novel-insight) weight. Set to 0: "Novel Insight" was retired from
# the rubric, so gen no longer affects the score — node + edge are the only signals.
EDS_GAMMA = 0.0


def compute_eds(node_score: float, edge_score: float, gen_score: float = 0.0) -> float:
    """Correctness-only EDS in [0, 1] = clamp01(α·node + β·edge + γ·gen).

    Two scored signals: concepts named correctly (node) and multi-concept / causal
    links correct (edge). γ is 0, so ``gen_score`` (novel insight) is accepted for
    signature/telemetry compatibility but does not affect the score. There is no
    authenticity/recitation gate — genuineness is not part of the rubric.
    """
    eds = EDS_ALPHA * node_score + EDS_BETA * edge_score + EDS_GAMMA * gen_score
    return round(min(1.0, max(0.0, eds)), 4)


# Hint ladder (P-Q): on a quantitative question a stalled student gets graded hints
# (a nudge toward an uncovered concept/link). Each hint taken costs a little EDS so
# "answered unaided" ranks above "needed a nudge", which ranks above "never got there"
# — but the penalty is gentle and capped, so a capable-but-stuck student still scores
# well. Values are knobs; MAX_HINT_RUNGS also caps how many hints the examiner offers.
HINT_EDS_PENALTY = 0.05   # per rung (5 points on the 0-100 scale)
MAX_HINT_RUNGS = 2        # at most this many graded hints per question


def safe_eval_arithmetic(formula, inputs=None):
    """Deterministically evaluate a plain arithmetic formula with variable substitution.

    P-Q execution model: a quantitative question's expected answer is stored as a
    formula + inputs, and the VALUE we keep is the one this function computes — never the
    LLM's own arithmetic. Returns a float, or None if the formula is empty, references an
    unknown name, uses an unsupported construct, or is not finite.

    Safe by construction: only numeric literals, the variables in `inputs`, the operators
    + - * / // % **, unary +/-, and a small whitelist of math functions are allowed. No
    attribute access, no arbitrary calls, no names outside `inputs`.
    """
    import ast as _ast
    import math as _math
    import operator as _op
    if not isinstance(formula, str) or not formula.strip():
        return None
    inputs = inputs if isinstance(inputs, dict) else {}
    ops = {
        _ast.Add: _op.add, _ast.Sub: _op.sub, _ast.Mult: _op.mul, _ast.Div: _op.truediv,
        _ast.Pow: _op.pow, _ast.Mod: _op.mod, _ast.FloorDiv: _op.floordiv,
        _ast.USub: _op.neg, _ast.UAdd: _op.pos,
    }
    funcs = {"sqrt": _math.sqrt, "exp": _math.exp, "log": _math.log, "ln": _math.log,
             "log10": _math.log10, "abs": abs, "pow": pow, "min": min, "max": max}

    def _ev(n):
        if isinstance(n, _ast.Constant):
            if isinstance(n.value, bool) or not isinstance(n.value, (int, float)):
                raise ValueError("non-numeric literal")
            return n.value
        if isinstance(n, _ast.BinOp) and type(n.op) in ops:
            return ops[type(n.op)](_ev(n.left), _ev(n.right))
        if isinstance(n, _ast.UnaryOp) and type(n.op) in ops:
            return ops[type(n.op)](_ev(n.operand))
        if isinstance(n, _ast.Name):
            v = inputs.get(n.id)
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                raise ValueError(f"unknown name {n.id}")
            return v
        if isinstance(n, _ast.Call) and isinstance(n.func, _ast.Name) and n.func.id in funcs:
            return funcs[n.func.id](*[_ev(a) for a in n.args])
        raise ValueError("unsupported expression")

    try:
        result = _ev(_ast.parse(formula.replace("^", "**"), mode="eval").body)
        return float(result) if isinstance(result, (int, float)) and _math.isfinite(result) else None
    except Exception:
        return None


# Execution weight (P-Q): the most a quantitative question's final numeric answer can be
# worth, as a fraction of its EDS. A professor sets execution_weight in [0, this]; 0 (the
# default) means the number never affects the score — reasoning only.
EXECUTION_WEIGHT_MAX = 0.10


def blend_execution(coverage_eds: float, execution_score: float, weight) -> float:
    """Blend setup-coverage EDS with a final-answer (execution) score (P-Q slice 3).

    ``final = (1 - w)·coverage + w·execution``, with ``w`` clamped to
    [0, EXECUTION_WEIGHT_MAX]. At w=0 (default) this returns ``coverage_eds`` unchanged,
    so the blend is inert unless a professor opts in. ``execution_score`` is in [0,1]
    (1.0 = within tolerance, 0.0 = wrong or no typed answer). All inputs tolerated.
    """
    try:
        w = float(weight)
    except (TypeError, ValueError):
        return round(float(coverage_eds), 4)
    w = min(max(w, 0.0), EXECUTION_WEIGHT_MAX)
    if w <= 0.0:
        return round(float(coverage_eds), 4)
    try:
        cov = float(coverage_eds)
        ex = min(max(float(execution_score), 0.0), 1.0)
    except (TypeError, ValueError):
        return round(float(coverage_eds), 4)
    return round(min(1.0, max(0.0, (1.0 - w) * cov + w * ex)), 4)


def apply_hint_penalty(eds: float, hints_used: int,
                       per_rung: float = HINT_EDS_PENALTY,
                       max_rungs: int = MAX_HINT_RUNGS) -> float:
    """Reduce a question's EDS [0,1] by the (capped) hint penalty, floored at 0.

    `per_rung` and `max_rungs` default to the global knobs but may be overridden per
    assignment (the professor's hint-ladder tuning)."""
    try:
        n = max(0, int(hints_used))
    except (TypeError, ValueError):
        n = 0
    try:
        cap = max(0, int(max_rungs))
    except (TypeError, ValueError):
        cap = MAX_HINT_RUNGS
    try:
        rung = max(0.0, float(per_rung))
    except (TypeError, ValueError):
        rung = HINT_EDS_PENALTY
    penalty = min(n, cap) * rung
    return round(max(0.0, float(eds) - penalty), 4)


# -- Upload / Ingestion Limits -------------------------------------------------

# Largest single file accepted for upload. Above this, presign rejects with a
# stated limit instead of letting a huge upload hang the ingest pipeline.
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB

# Largest PDF (in pages) the text extractor will process. Above this, ingestion
# fails with a stated limit rather than timing out with no message.
MAX_PDF_PAGES = 300

# -- LLM Call Budgets ----------------------------------------------------------
# Student/professor requests sit behind CloudFront's 60s origin read timeout, so
# every in-request budget below stays well under 60s.

# Expected-path (rubric) generation. Runs in a background thread, so not bound by
# the 60s origin timeout; generous vs. the ~10s a healthy call takes.
EXPECTED_PATH_TIMEOUT_S = 40
LLM_MAX_TOKENS_EXPECTED_PATH = 3000
# How long an answer waits for an already-queued path before grading without one
# (inside the request). Professor dry-runs (is_preview) answer seconds after the
# draft is built and exist to verify scoring, so they may wait longer.
EXPECTED_PATH_WAIT_S = 6.0
PREVIEW_EXPECTED_PATH_WAIT_S = 25.0
# Per-turn evaluation call every answer pays (healthy ~2-4s).
EVAL_TIMEOUT_S = 20
# Synchronous "Regenerate questions" call; degrades to the stored bank on timeout.
REGEN_LLM_TIMEOUT_S = 45
LLM_MAX_TOKENS_REGENERATE = 8000
# Startup warm-up ping per model.
LLM_WARMUP_TIMEOUT_S = 15
# Gap-note error-cause labelling call.
GAP_CAUSE_TIMEOUT_S = 30
LLM_MAX_TOKENS_GAP_CAUSES = 1500
# Agent-cohort simulation calls (per call, single retry).
SIM_LLM_TIMEOUT_S = 40

# -- Questions & Exams ---------------------------------------------------------

DEFAULT_GENERATE_COUNT = 5          # questions per "generate" request
DEFAULT_EXAM_QUESTION_COUNT = 12    # questions per assembled exam
DEFAULT_EXAM_MINUTES = 30
MIN_EXAM_MINUTES = 5
MAX_EXAM_MINUTES = 180
MAX_QUESTION_POINTS = 10
# Highest time_limit_minutes a professor can set on an assignment.
MAX_TIME_LIMIT_MINUTES = 100000
# Optional per-answer time limit a professor can set (seconds).
MIN_ANSWER_TIME_LIMIT_S = 15
MAX_ANSWER_TIME_LIMIT_S = 1800
# Assignment types where a student may ask for an alternate question.
ALTERNATE_QUESTION_TYPES = ("practice", "assignment")

# -- Assessment Limits ---------------------------------------------------------
# Mirrored for the UI in frontend/src/config.ts — keep the two in step.

# Completed attempts a student gets when the professor hasn't set max_attempts.
DEFAULT_MAX_ATTEMPTS = {"practice": 5, "assignment": 1, "exam": 1}
# Highest max_attempts a professor can set.
MAX_ATTEMPTS_LIMIT = 500

# Student answers per question (opening answer + follow-ups) when the professor
# hasn't set max_turns, and the highest value they can set.
DEFAULT_MAX_TURNS = 5
MAX_TURNS_LIMIT = 20

# Course weeks a material can be assigned to; unassigned = MIN_MATERIAL_WEEK.
# (Also enforced by the material_week_range CHECK in migration_036.)
MIN_MATERIAL_WEEK = 0
MAX_MATERIAL_WEEK = 30

# -- Demo Links ----------------------------------------------------------------

# Credential-free demo links (incl. the professor "Share as demo" button, which
# mints with the defaults): days valid and attempts allowed, and their ceilings.
DEMO_LINK_DEFAULT_DAYS = 45
DEMO_LINK_MAX_DAYS = 60
DEMO_LINK_DEFAULT_ATTEMPTS = 50
DEMO_LINK_MAX_ATTEMPTS = 500

# -- Join Links ----------------------------------------------------------------

JOIN_LINK_DEFAULT_DAYS = 14
JOIN_LINK_MAX_DAYS = 120

# -- Course Search -------------------------------------------------------------

DEFAULT_SEARCH_K = 10
MAX_SEARCH_K = 50

# -- Analytics -----------------------------------------------------------------

# Mastery a concept must reach before gap notes stop flagging it.
GAP_TARGET = 0.6
# A topic needs at least this many student responses before its % is trustworthy;
# below it the UI shows "not enough evidence" instead of a misleading number.
MIN_EVIDENCE = 3
# Weak-answer excerpts fed to the gap-note categorizer, and max chars each.
GAP_NOTE_MAX_EXCERPTS = 40
GAP_NOTE_EXCERPT_CHARS = 600

# -- Integrity -----------------------------------------------------------------

# Distinct off-portal destinations retained per session (most recent).
NAVIGATE_DEST_CAP = 20

# -- Agent Simulations ---------------------------------------------------------

SIM_DEFAULT_AGENTS = 4
SIM_MAX_AGENTS = 10
DEFAULT_MAX_FOLLOWUPS = 2           # Socratic probe rounds per question in a sim
SIM_MAX_FOLLOWUPS = 4

# -- Organization Defaults -----------------------------------------------------

# Default organization name used when no explicit org header is provided.
DEFAULT_ORG_NAME = "epistemy"
