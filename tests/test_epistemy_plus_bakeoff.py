"""Unit tests for the Epistemy+ speech-model bake-off aggregation."""
from epistemy_plus.bakeoff import aggregate_bakeoff, format_table


# Two mock exams; model A nails everything, model B mislabels a speaker and misses a drug.
CASES = [
    {
        "drug_terms": ["warfarin", "digoxin"],
        "reference": [["what is the dose", "professor"], ["ten mg warfarin", "student"]],
        "hypotheses": {
            "A": [["what is the dose", "professor"], ["ten mg warfarin", "student"]],
            "B": [["what is the dose", "professor"], ["ten mg warfarin", "professor"]],  # speaker wrong
        },
    },
    {
        "drug_terms": ["warfarin", "digoxin"],
        "reference": [["give digoxin now", "professor"]],
        "hypotheses": {
            "A": [["give digoxin now", "professor"]],
            "B": [["give something now", "professor"]],   # digoxin missed
        },
    },
]


def test_model_a_passes_both_gates():
    out = aggregate_bakeoff(CASES)
    assert out["A"]["drug_recall"] == 1.0
    assert out["A"]["speaker_accuracy"] == 1.0
    assert out["A"]["pass"] is True


def test_model_b_fails_both_gates_with_microaveraged_numbers():
    out = aggregate_bakeoff(CASES)
    # drug terms scored across both exams: warfarin(1) + digoxin(1) = 2; B found only warfarin.
    assert out["B"]["drug_terms_scored"] == 2
    assert out["B"]["drug_recall"] == 0.5
    # speaker words aligned: exam1 is identical text -> all 7 tokens match (4 prof, 3
    # student mislabeled prof); exam2 drops "digoxin" -> only "give"/"now" align (2, both
    # prof, correct). 9 matched, 6 correct -> 0.6667. Fails the 95% gate.
    assert out["B"]["words_scored"] == 9
    assert out["B"]["speaker_accuracy"] == round(6 / 9, 4)
    assert out["B"]["pass"] is False


def test_custom_gate_can_pass_a_marginal_model():
    # B is drug 0.5 / speaker 0.67 — both clear a lenient 0.5 gate, so pass flips to True.
    out = aggregate_bakeoff(CASES, gate=0.5)
    assert out["B"]["pass"] is True
    # ...and still fails the default 0.95 gate.
    assert aggregate_bakeoff(CASES)["B"]["pass"] is False


def test_table_lists_best_drug_recall_first_and_marks_pass():
    table = format_table(aggregate_bakeoff(CASES))
    lines = table.splitlines()
    assert lines[1].startswith("A")        # A (100%) before B
    assert "PASS" in lines[1] and "fail" in lines[2]


def test_empty_cases_give_no_rows():
    assert aggregate_bakeoff([]) == {}


# ── OT-11: the bakeoff root span ─────────────────────────────────────────────
def test_bakeoff_emits_root_span_with_gate_attrs():
    from opentelemetry import trace
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
    from backend.observability import configure_tracing
    from epistemy_plus.bakeoff import aggregate_bakeoff

    configure_tracing()
    exp = InMemorySpanExporter()
    trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(exp))
    exp.clear()

    cases = [{"reference": [["warfarin", "student"]], "drug_terms": ["warfarin"],
              "hypotheses": {"m1": [["warfarin", "student"]]}}]
    aggregate_bakeoff(cases, gate=0.95)

    span = next(s for s in exp.get_finished_spans() if s.name == "plus.bakeoff")
    attrs = dict(span.attributes)
    assert attrs["epistemy.gate.threshold"] == 0.95
    assert attrs["epistemy.gate.passed"] is True
