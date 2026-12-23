"""Unit tests for the Epistemy+ review guards (quote grounding + shadow mode)."""
from epistemy_plus.review import quote_grounded, grounded_suggestions, reveal_when_graded

TRANSCRIPT = "Professor: what is the mechanism. Student: warfarin inhibits vitamin K epoxide reductase."


def test_verbatim_quote_is_grounded_ignoring_case_space_punctuation():
    assert quote_grounded("Warfarin inhibits vitamin K epoxide reductase", TRANSCRIPT) is True
    assert quote_grounded("vitamin k   epoxide, reductase", TRANSCRIPT) is True


def test_quote_not_in_transcript_is_not_grounded():
    assert quote_grounded("it activates the enzyme", TRANSCRIPT) is False


def test_empty_quote_is_never_grounded():
    assert quote_grounded("", TRANSCRIPT) is False
    assert quote_grounded("   ", TRANSCRIPT) is False


def test_grounded_suggestions_shows_only_cited_ones():
    sugg = [
        {"id": 1, "quote": "warfarin inhibits vitamin K epoxide reductase", "text": "correct mechanism"},
        {"id": 2, "quote": "student named the wrong enzyme", "text": "hallucinated — no such quote"},
    ]
    out = grounded_suggestions(sugg, TRANSCRIPT)
    assert [s["id"] for s in out["shown"]] == [1]
    assert [s["id"] for s in out["suppressed"]] == [2]      # ungrounded → never shown


def test_shadow_mode_hides_ai_until_professor_grades():
    ai = {"score": 7, "suggestions": []}
    hidden = reveal_when_graded(False, ai)
    assert hidden["hidden"] is True and "shadow_mode" in hidden["reason"]
    assert reveal_when_graded(True, ai) is ai                # revealed once graded
