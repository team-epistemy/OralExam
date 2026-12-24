"""Unit tests for the Epistemy+ second-pass guard (never correct a student)."""
from epistemy_plus.second_pass import diff_passes, review_second_pass
from epistemy_plus.transcription import SPEAKER_PROFESSOR, SPEAKER_STUDENT

DRUGS = ["warfarin", "coumadin", "digoxin"]


def _q(prof, student):
    return [(prof, SPEAKER_PROFESSOR), (student, SPEAKER_STUDENT)]


def test_no_change_is_safe():
    first = _q("what is the drug", "ten mg warfarin")
    out = review_second_pass(first, list(first), DRUGS)
    assert out["changes"] == [] and out["safe"] is True


def test_professor_side_change_is_allowed():
    first = _q("what is teh drug", "ten mg warfarin")   # professor typo fixed by pass 2
    second = _q("what is the drug", "ten mg warfarin")
    out = review_second_pass(first, second, DRUGS)
    assert len(out["changes"]) == 1
    assert out["student_substantive"] == [] and out["safe"] is True


def test_student_drug_normalization_is_allowed():
    # Misheard brand -> generic, both on the drug list: a controlled normalization.
    first = _q("what is the drug", "ten mg coumadin")
    second = _q("what is the drug", "ten mg warfarin")
    out = review_second_pass(first, second, DRUGS)
    assert out["safe"] is True and out["student_substantive"] == []


def test_student_substantive_change_is_blocked():
    # The pass rewrites the student's answer meaning — exactly what the gate forbids.
    first = _q("is the dose safe", "no it is too high")
    second = _q("is the dose safe", "yes it is correct")
    out = review_second_pass(first, second, DRUGS)
    assert out["safe"] is False
    assert len(out["student_substantive"]) == 1
    assert out["student_substantive"][0]["before"] == "no it is too high"


def test_student_non_drug_word_change_is_substantive_even_if_small():
    first = _q("q", "take warfarin daily")
    second = _q("q", "take warfarin weekly")           # daily->weekly is not a drug term
    assert review_second_pass(first, second, DRUGS)["safe"] is False


def test_dropped_or_added_student_segment_is_substantive():
    first = [("q", SPEAKER_PROFESSOR), ("the answer is five", SPEAKER_STUDENT)]
    second = [("q", SPEAKER_PROFESSOR)]                 # student answer dropped
    out = review_second_pass(first, second, DRUGS)
    assert out["safe"] is False


def test_diff_reports_every_change_for_the_audit():
    first = _q("a", "b")
    second = _q("A", "b")
    changes = diff_passes(first, second)
    assert len(changes) == 1 and changes[0]["before"] == "a" and changes[0]["after"] == "A"
