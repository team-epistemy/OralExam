"""Speech-model bake-off runner (Epistemy+ Sprint 0).

Sprint 0 compares candidate speech models on OUR 20 hand-transcribed mock exams
("one speech model is chosen on our own numbers"). This aggregates the per-exam
accuracy (accuracy.py) across every mock exam, per model, so the choice is one table:
which model clears the 95% drug-name and speaker gates on our recordings.

A case is one mock exam as JSON:
    {
      "drug_terms": ["warfarin", "digoxin", ...],
      "reference":  [["what is the dose", "professor"], ["ten mg warfarin", "student"]],
      "hypotheses": {"assemblyai": [[...]], "speechmatics": [[...]], "open-whisper": [[...]]}
    }
`aggregate_bakeoff` is pure (unit-tested); the CLI just loads a folder of cases and prints.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from backend.observability import journey_span, set_journey_attributes

from epistemy_plus.accuracy import drug_term_recall, speaker_accuracy, GATE


def _segments(raw) -> list:
    # JSON arrays [text, speaker] -> (text, speaker) tuples.
    return [(seg[0], seg[1]) for seg in raw]


def aggregate_bakeoff(cases, gate: float = GATE) -> dict:
    """Micro-average each model's drug recall and speaker accuracy across all cases
    (sum of hits over sum of opportunities, so longer exams weigh more — the fair
    exam-day measure). Returns ``{model: {...metrics, pass}}``."""
    # OT-11: the whole aggregation is the plus.bakeoff root span; gate threshold +
    # whether every model cleared it are the signal (no transcript text on the span).
    with journey_span("plus.bakeoff", attributes={"epistemy.gate.threshold": gate}):
        acc: dict = {}
        for case in cases:
            ref = _segments(case["reference"])
            ref_text = " ".join(t for t, _ in ref)
            drug_terms = case.get("drug_terms", [])
            for model, raw_hyp in case.get("hypotheses", {}).items():
                hyp = _segments(raw_hyp)
                a = acc.setdefault(model, {"dt": 0, "df": 0, "sm": 0, "sc": 0})
                dr = drug_term_recall(ref_text, " ".join(t for t, _ in hyp), drug_terms)
                sp = speaker_accuracy(ref, hyp)
                a["dt"] += dr["total"]; a["df"] += dr["found"]
                a["sm"] += sp["matched"]; a["sc"] += sp["correct"]
        out: dict = {}
        for model, a in acc.items():
            drug_recall = (a["df"] / a["dt"]) if a["dt"] else 1.0
            spk = (a["sc"] / a["sm"]) if a["sm"] else 1.0
            out[model] = {
                "drug_recall": round(drug_recall, 4),
                "speaker_accuracy": round(spk, 4),
                "drug_terms_scored": a["dt"],
                "words_scored": a["sm"],
                "pass": drug_recall >= gate and spk >= gate,
            }
        set_journey_attributes(**{"epistemy.gate.passed": all(m["pass"] for m in out.values()) if out else True})
        return out


def load_cases(folder: str) -> list:
    """Load every *.json mock-exam case in ``folder`` (stem becomes the case name)."""
    cases = []
    for path in sorted(Path(folder).glob("*.json")):
        case = json.loads(path.read_text())
        case.setdefault("name", path.stem)
        cases.append(case)
    return cases


def format_table(result: dict, gate: float = GATE) -> str:
    """Human-readable gate table, best drug recall first."""
    rows = sorted(result.items(), key=lambda kv: kv[1]["drug_recall"], reverse=True)
    lines = [f"{'model':<18} {'drug recall':>12} {'speaker acc':>12} {'gate ' + str(gate):>10}"]
    for model, m in rows:
        verdict = "PASS" if m["pass"] else "fail"
        lines.append(f"{model:<18} {m['drug_recall']*100:>11.1f}% {m['speaker_accuracy']*100:>11.1f}% {verdict:>10}")
    return "\n".join(lines)


def main() -> None:
    folder = sys.argv[1] if len(sys.argv) > 1 else "."
    cases = load_cases(folder)
    if not cases:
        print(f"no *.json cases in {folder}")
        return
    result = aggregate_bakeoff(cases)
    print(f"bake-off over {len(cases)} mock exam(s):\n")
    print(format_table(result))


if __name__ == "__main__":
    main()
