"""Feedback 2: the "what a full score still needs" narrative (per answer + per session).

A second feedback variant, shown alongside the existing one-sentence examiner
feedback so the team can compare which reads better. Where Feedback 1 says what was
strong or thin, Feedback 2 tells the student exactly what is still required for full
credit — in 2-3 plain sentences, no point values.

Why this is cheap and safe: the per-answer score is fully determined by the
question's ``expected_path`` rubric (EDS = alpha*node + beta*edge, see
``backend.constants.compute_eds``), and the examiner already records which nodes and
edges the student demonstrated (``eds_components``). So "what's still needed" is a
set difference over the rubric, not a judgement call. The LLM only PHRASES the
already-selected items, so it cannot invent a requirement that isn't scored.

This module is web-free and deterministic (import-light, unit-tested). The single
non-deterministic step — turning the selected items into prose — is an LLM seam that
lives in the caller: we build the prompt and parse the reply, and we ship a
deterministic fallback for when the model is unavailable. That boundary keeps the
diff + composition testable and the phrasing evaluable separately.

IMPORTANT (disclosure): a Feedback 2 body NAMES rubric concepts the student never
produced. That is the point after the fact, but it is an answer key while attempts
remain — the live examiner prompt forbids it outright ("Never name, define, or hint
at a concept the student has not already produced"). Callers must only surface this
on a finished session, and must withhold it on a graded item until release.
"""
from __future__ import annotations

from typing import Any

# Bump when the prompt or the output shape changes, so cached bodies regenerate
# instead of serving prose built to older rules.
FEEDBACK_V2_VERSION = 1

# Plain text only: the Results UI renders these bodies as text, so markdown would
# surface as literal asterisks.
_STYLE_RULES = (
    "STYLE (hard rules):\n"
    "- 2-3 sentences. Plain prose. No bullets, no headings, no line breaks.\n"
    "- Plain text only: NO markdown, no asterisks, no bold.\n"
    "- Never mention points, scores, percentages, weights, or how much anything "
    "is worth.\n"
    "- Never use the words 'node', 'edge', 'rubric', 'EDS', or 'expected path'.\n"
    "- Open by crediting what they actually got, in a half-sentence — no praise "
    "words ('great', 'nice', 'good job'), just what they established.\n"
    "- Then name what is missing and explain the mechanism in plain language a "
    "student can act on, not as a definition to memorize.\n"
    "- Close by stating the completed chain compactly.\n"
    "- Second person, direct, matter-of-fact. No encouragement filler.\n"
    "- Do not ask a question. This is not a probe.\n"
)

# The locked reference voice (approved sample). Given to the model verbatim so the
# register stays put across questions and courses.
_REFERENCE = (
    "REFERENCE (match this voice and length exactly):\n"
    "\"You've got both ends - debt raises risk, and risk raises what shareholders "
    "demand. What's missing is the middle: the measure CAPM actually prices is "
    "equity beta, and it rises because debt gets paid before equity, so the cash "
    "left for shareholders swings more. Add that step and the chain closes - more "
    "leverage, higher beta, higher cost of equity.\"\n"
)


def _label(item: Any) -> str:
    """Best-effort display label for a rubric node (dict or bare string)."""
    if isinstance(item, dict):
        return str(item.get("label") or item.get("name") or "").strip()
    return str(item or "").strip()


def _norm(text: Any) -> str:
    """Case/space-insensitive key for matching demonstrated labels to rubric labels."""
    return " ".join(str(text or "").strip().lower().split())


def rubric_diff(expected_path: Any, nodes_detected, edges_demonstrated) -> dict:
    """Split a question's rubric into what the student earned and what's still needed.

    ``expected_path``: the question's stored rubric, ``{nodes: [...], edges: [...]}``.
    ``nodes_detected``: labels the examiner credited (union across the question's
    sub-turns). ``edges_demonstrated``: credited edge INDICES into ``edges`` — that
    is how the examiner reports them, and how they are scored.

    Node matching is by normalized label, because the examiner echoes labels back as
    free text and casing/spacing drifts. An unmatched detected label is ignored here
    (it is a novel extension, scored separately), never counted as a rubric hit.

    Returns ``{earned_nodes, missing_nodes, earned_edges, missing_edges, complete}``,
    with edges carried as ``{index, src, dst, link_type, explanation}``.
    """
    path = expected_path if isinstance(expected_path, dict) else {}
    exp_nodes = [n for n in (path.get("nodes") or []) if _label(n)]
    exp_edges = list(path.get("edges") or [])

    detected = {_norm(n) for n in (nodes_detected or []) if _norm(n)}
    earned_nodes, missing_nodes = [], []
    for n in exp_nodes:
        lbl = _label(n)
        entry = {"label": lbl,
                 "definition": str((n or {}).get("definition") or "").strip()
                 if isinstance(n, dict) else ""}
        (earned_nodes if _norm(lbl) in detected else missing_nodes).append(entry)

    # Indices only: a label-based match would silently credit the wrong link when two
    # edges share a src or dst.
    shown = set()
    for i in (edges_demonstrated or []):
        try:
            shown.add(int(i))
        except (TypeError, ValueError):
            continue

    earned_edges, missing_edges = [], []
    for i, e in enumerate(exp_edges):
        e = e if isinstance(e, dict) else {}
        entry = {"index": i,
                 "src": str(e.get("src") or "").strip(),
                 "dst": str(e.get("dst") or "").strip(),
                 "link_type": str(e.get("link_type") or e.get("edge_type") or "").strip(),
                 "explanation": str(e.get("explanation") or "").strip()}
        (earned_edges if i in shown else missing_edges).append(entry)

    return {
        "earned_nodes": earned_nodes,
        "missing_nodes": missing_nodes,
        "earned_edges": earned_edges,
        "missing_edges": missing_edges,
        # No rubric at all (expected_path never generated) is NOT "complete" — there
        # is simply nothing to say, and the caller suppresses Feedback 2.
        "complete": bool(exp_nodes or exp_edges)
        and not missing_nodes and not missing_edges,
        "scorable": bool(exp_nodes or exp_edges),
    }


def _chain_phrase(edges) -> str:
    """Compact 'a -> b -> c' rendering of a rubric's causal chain, for the fallback."""
    if not edges:
        return ""
    parts = [edges[0].get("src", "")]
    for e in edges:
        dst = e.get("dst", "")
        if dst and dst != parts[-1]:
            parts.append(dst)
    parts = [p for p in parts if p]
    return " to ".join(parts) if len(parts) > 1 else ""


def fallback_answer_body(diff: dict) -> str:
    """Deterministic Feedback 2 for one answer, used when the model is unavailable.

    Plainer than the generated prose (it stitches stored rubric text rather than
    rewriting it), but it never lies and never needs a network call.
    """
    if not diff.get("scorable"):
        return ""
    if diff.get("complete"):
        return ("You covered the full chain this question asks for, start to finish. "
                "Nothing is missing here.")

    got = [n["label"] for n in diff.get("earned_nodes") or []]
    miss_n = [n["label"] for n in diff.get("missing_nodes") or []]
    miss_e = diff.get("missing_edges") or []

    bits = []
    if got:
        bits.append("You established " + _series(got) + ".")
    if miss_n:
        bits.append("What's still missing is " + _series(miss_n) + ".")
    for e in miss_e[:2]:
        expl = e.get("explanation")
        if expl:
            bits.append(expl.rstrip(".") + ".")
        elif e.get("src") and e.get("dst"):
            bits.append(f"Connect {e['src']} to {e['dst']}.")
    chain = _chain_phrase(diff.get("earned_edges", []) + miss_e)
    if chain:
        bits.append(f"Trace it end to end: {chain}.")
    return " ".join(bits).strip()


def _series(items) -> str:
    """'a', 'a and b', 'a, b and c'."""
    items = [i for i in items if i]
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    return ", ".join(items[:-1]) + " and " + items[-1]


def build_prompt() -> str:
    """System prompt: phrase pre-selected rubric gaps as Feedback 2 bodies.

    One call covers the whole session — every question plus the overall summary — so
    a Results page costs one request, not one per question.
    """
    return (
        "You write 'Feedback 2' for an Epistemy oral exam: a short narrative telling a "
        "student exactly what their answer still needs to earn full credit.\n\n"
        "You are GIVEN the gaps. Do NOT decide what is missing, do NOT add "
        "requirements, and do NOT mention anything absent from the supplied items. "
        "Your only job is to phrase the supplied items as prose the student can act "
        "on.\n\n"
        + _STYLE_RULES + "\n" + _REFERENCE + "\n"
        "For 'overall', write 2-3 sentences about the session as a whole: the pattern "
        "that held up across questions and the pattern that is missing. Same rules. "
        "Never list question numbers.\n\n"
        "Respond ONLY with minified JSON, no prose and no code fences:\n"
        '{"questions": {"<question_id>": "2-3 sentences"}, "overall": "2-3 sentences"}'
    )


def build_user_message(items: list, overall_ctx: dict) -> str:
    """Render the deterministic diffs into the model's user turn.

    ``items``: one dict per question needing a body —
    ``{question_id, question_text, answer, diff}``.
    ``overall_ctx``: ``{answered, total, recurring_gaps}`` for the session summary.
    """
    out = []
    for it in items:
        d = it.get("diff") or {}
        out.append(f"QUESTION_ID: {it.get('question_id')}")
        out.append(f"Question: {it.get('question_text') or ''}")
        out.append(f"Student's answer: {it.get('answer') or '(no answer given)'}")
        got_n = [n["label"] for n in d.get("earned_nodes") or []]
        got_e = [f"{e['src']} -> {e['dst']}" for e in d.get("earned_edges") or []]
        out.append("Already credited - concepts: " + (_series(got_n) or "none")
                   + "; links: " + (_series(got_e) or "none"))
        out.append("STILL NEEDED FOR FULL CREDIT:")
        for n in d.get("missing_nodes") or []:
            defn = f" ({n['definition']})" if n.get("definition") else ""
            out.append(f"  - name the concept: {n['label']}{defn}")
        for e in d.get("missing_edges") or []:
            expl = f" - mechanism: {e['explanation']}" if e.get("explanation") else ""
            out.append(f"  - explain the link: {e['src']} -> {e['dst']}{expl}")
        out.append("")

    out.append("SESSION OVERALL:")
    out.append(f"Answered {overall_ctx.get('answered', 0)} of "
               f"{overall_ctx.get('total', 0)} questions.")
    recurring = overall_ctx.get("recurring_gaps") or []
    if recurring:
        out.append("Gaps that recurred across questions: " + _series(recurring) + ".")
    out.append("")
    out.append("Write one entry per QUESTION_ID above, plus 'overall'.")
    return "\n".join(out)


def recurring_gaps(diffs, limit: int = 3) -> list:
    """Missing concepts that show up on more than one question, most frequent first.

    Feeds the session-level narrative: a gap the student hit once is a question they
    missed, a gap they hit three times is the thing to go study.
    """
    counts: dict = {}
    for d in diffs or []:
        for n in (d or {}).get("missing_nodes") or []:
            lbl = n.get("label")
            if lbl:
                counts[lbl] = counts.get(lbl, 0) + 1
    repeated = [(lbl, c) for lbl, c in counts.items() if c > 1]
    repeated.sort(key=lambda kv: (-kv[1], kv[0]))
    return [lbl for lbl, _ in repeated[:limit]]


def parse_reply(raw: Any) -> dict:
    """Pull {question_id: body} + overall out of the model's JSON, defensively.

    A missing or non-string entry is dropped rather than rendered, so the caller
    falls back per question instead of printing 'None' at a student.
    """
    if not isinstance(raw, dict):
        return {"questions": {}, "overall": ""}
    qs = raw.get("questions")
    questions = {}
    if isinstance(qs, dict):
        for qid, body in qs.items():
            if isinstance(body, str) and body.strip():
                questions[str(qid)] = body.strip()
    overall = raw.get("overall")
    return {"questions": questions,
            "overall": overall.strip() if isinstance(overall, str) else ""}


def fallback_overall_body(overall_ctx: dict) -> str:
    """Deterministic session-level Feedback 2."""
    answered = overall_ctx.get("answered", 0)
    total = overall_ctx.get("total", 0)
    recurring = overall_ctx.get("recurring_gaps") or []
    base = f"You gave an answer on {answered} of {total} questions."
    if recurring:
        return (base + " The same gap came up more than once: "
                + _series(recurring) + ". Start there - it is costing you across "
                "questions, not just on one.")
    return base + " Work through the missing step on each question above."
