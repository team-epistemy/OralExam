"""Unit tests for the Epistemy+ transcription accuracy gates."""
from epistemy_plus.accuracy import drug_term_recall, speaker_accuracy, accuracy_report

DRUGS = ["warfarin", "digoxin", "sodium bicarbonate", "metformin"]


# ── drug-name recall ─────────────────────────────────────────────────────────
def test_all_drugs_present_is_full_recall():
    ref = "give warfarin then digoxin and sodium bicarbonate"
    out = drug_term_recall(ref, ref, DRUGS)
    assert out["recall"] == 1.0 and out["missed"] == [] and out["total"] == 3


def test_missed_drug_lowers_recall_and_is_listed():
    ref = "start warfarin and digoxin"
    hyp = "start warfarin and the other one"
    out = drug_term_recall(ref, hyp, DRUGS)
    assert out["total"] == 2 and out["found"] == 1
    assert out["recall"] == 0.5 and out["missed"] == ["digoxin"]


def test_multiword_drug_and_case_insensitive():
    out = drug_term_recall("Sodium Bicarbonate was given", "we used sodium bicarbonate", DRUGS)
    assert out["recall"] == 1.0
    assert out["per_term"]["sodium bicarbonate"] == {"reference": 1, "found": 1}


def test_counts_multiple_occurrences():
    out = drug_term_recall("warfarin warfarin warfarin", "warfarin warfarin", ["warfarin"])
    assert out["total"] == 3 and out["found"] == 2 and out["recall"] == round(2 / 3, 4)


def test_no_drug_in_reference_is_full_recall():
    out = drug_term_recall("no medicines mentioned", "nor here", DRUGS)
    assert out["total"] == 0 and out["recall"] == 1.0


def test_word_boundary_avoids_false_positive():
    # "warfarinoid" must not count as a "warfarin" mention.
    out = drug_term_recall("the warfarinoid compound", "warfarinoid", ["warfarin"])
    assert out["total"] == 0


# ── speaker attribution ──────────────────────────────────────────────────────
def test_perfect_speaker_attribution():
    ref = [("what is the mechanism", "professor"), ("it blocks the enzyme", "student")]
    out = speaker_accuracy(ref, list(ref))
    assert out["accuracy"] == 1.0 and out["matched"] == 8


def test_swapped_speaker_is_penalized():
    ref = [("what is the dose", "professor"), ("ten milligrams", "student")]
    hyp = [("what is the dose", "professor"), ("ten milligrams", "professor")]  # student words mislabeled
    out = speaker_accuracy(ref, hyp)
    assert out["matched"] == 6 and out["correct"] == 4         # 4 prof words right, 2 student wrong
    assert out["accuracy"] == round(4 / 6, 4)


def test_only_aligned_words_are_scored_for_speaker():
    # The hypothesis drops/garbles a word; speaker is scored only on words that align.
    ref = [("explain the renal clearance pathway", "student")]
    hyp = [("explain the clearance pathway", "student")]       # "renal" missing
    out = speaker_accuracy(ref, hyp)
    assert out["matched"] == 4 and out["accuracy"] == 1.0      # 4 aligned words, all right speaker


# ── combined report + gates ──────────────────────────────────────────────────
def test_report_passes_both_gates():
    ref = [("administer warfarin now", "professor"), ("understood", "student")]
    rep = accuracy_report(ref, list(ref), DRUGS)
    assert rep["pass"] is True
    assert rep["passes_drug_gate"] and rep["passes_speaker_gate"]


def test_report_fails_drug_gate():
    ref = [("give warfarin and digoxin", "professor")]
    hyp = [("give warfarin and something", "professor")]        # digoxin missed -> 0.5 recall
    rep = accuracy_report(ref, hyp, DRUGS)
    assert rep["passes_drug_gate"] is False and rep["pass"] is False


def test_custom_gate_threshold():
    ref = [("warfarin warfarin warfarin warfarin", "professor")]
    hyp = [("warfarin warfarin warfarin missing", "professor")]  # 3/4 = 0.75
    assert accuracy_report(ref, hyp, ["warfarin"], gate=0.7)["passes_drug_gate"] is True
    assert accuracy_report(ref, hyp, ["warfarin"], gate=0.8)["passes_drug_gate"] is False
