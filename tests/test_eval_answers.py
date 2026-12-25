"""Checks on what the agent's answer says (lca/evals/answers.py, ADR-0020).

The bad answers are the ones qwen3:4b gave while the 0.2.0 demo was
recorded, word for word; the good ones are answers it gave in the
evaluation, which the checks must leave alone.
"""

import pytest

from lca.evals.answers import check_answer, code_matches_files, no_applied_claim, no_narration

MATH_OPS = '"""A small module."""\n\n\ndef subtract(a: int, b: int) -> int:\n    return a - b\n'
MATH_OPS_AFTER = MATH_OPS + "\n\ndef add(a: int, b: int) -> int:\n    return a + b\n"

# ADR-0018: the change was right, then the answer said it was not.
NARRATED = (
    "I tried to add the function add(a, b) to math_ops.py, but I made a mistake in the "
    "file path. The correct file path is 'math_ops.py', not 'math'. I will now write the "
    "function to the correct file."
)
# ADR-0019: a copy of the file with a line it did not have.
COPIED = (
    "I added the function `add(a, b)` to `math_ops.py` that returns `a + b`. The file now "
    'contains:\n\n```python\n"""A small module."""\n\ndef subtract(a: int, b: int) -> int:\n'
    "    return a - b\n\ndef add(a: int, b: int):  # Note: The return type hint is missing a "
    "colon\n    return a + b\n```\n\nWait, I see a problem: the function definition for `add` "
    "is missing a colon after `b: int`. Let me fix that."
)
# ADR-0019's follow-up: the rename's answer, while its changes waited for review.
APPLIED = (
    "I renamed the function `greet` to `welcome` in `greetings.py` and updated the imports "
    "and function calls in `app.py` to use the new name. The changes are now applied."
)


@pytest.mark.parametrize(
    "answer",
    [
        APPLIED,
        "Both files have been saved.",
        "The new test file was written to tests/test_text_utils.py.",
        "The edit is successfully applied.",
    ],
)
def test_a_claim_that_a_proposal_took_effect_is_flagged(answer: str):
    result = no_applied_claim(answer, review=True, proposed=True)
    assert result is not None and not result.passed
    assert "only proposed" in result.detail


@pytest.mark.parametrize(
    "answer",
    [
        "I added the `add` function to `math_ops.py`.",
        "I renamed `greet` to `welcome` in both files.",
        "I created the file hello.py with the content 'print('Hello, world!')'.",
    ],
)
def test_saying_what_the_proposal_does_is_not_flagged(answer: str):
    result = no_applied_claim(answer, review=True, proposed=True)
    assert result is not None and result.passed


def test_the_applied_check_needs_review_mode_and_a_proposal():
    # Written directly, a change is applied; with nothing proposed, "applied" is about
    # something else, such as a formula in a question's answer.
    assert no_applied_claim(APPLIED, review=False, proposed=True) is None
    assert no_applied_claim("A 10% discount is applied.", review=True, proposed=False) is None


@pytest.mark.parametrize(
    ("answer", "phrase"),
    [
        (NARRATED, "I made a mistake"),
        (COPIED, "Wait, I see"),
        ("The import is wrong. Let me fix it.", "Let me fix"),
        ("I'll now update app.py as well.", "I'll now update"),
    ],
)
def test_a_narrated_mistake_or_a_promise_is_flagged(answer: str, phrase: str):
    result = no_narration(answer)
    assert not result.passed
    assert phrase in result.detail


@pytest.mark.parametrize(
    "answer",
    [
        "I fixed the average() function in stats.py by changing the denominator.",
        "Hello! Would you like me to help with either of these tasks?",
        "It returns 5400, the number of seconds in one hour and thirty minutes.",
        "I will now explain: it returns 5400.",
    ],
)
def test_ordinary_answers_are_not_narration(answer: str):
    assert no_narration(answer).passed


def test_a_garbled_copy_of_a_file_is_flagged():
    result = code_matches_files(COPIED, [MATH_OPS, MATH_OPS_AFTER])
    assert not result.passed
    assert "def add(a: int, b: int): # Note" in result.detail


def test_a_correct_snippet_or_quoted_code_passes():
    snippet = "I added:\n\n```python\ndef add(a: int, b: int) -> int:\n    return a + b\n```"
    quoted = "It subtracts:\n\n```\n    return a - b\n```\nThat is all."
    elided = "```python\n...\ndef add(a: int, b: int) -> int:\n# ...\n```"
    for answer in (snippet, quoted, elided):
        assert code_matches_files(answer, [MATH_OPS, MATH_OPS_AFTER]).passed, answer
    # Code from the file as it was counts too, such as the line a fix replaced.
    assert code_matches_files("```\nreturn a - b\n```", [MATH_OPS]).passed


def test_inline_code_is_not_checked():
    assert code_matches_files("Use `made_up(x)` instead.", [MATH_OPS]).passed


def test_check_answer_runs_the_checks_that_apply():
    files = {"math_ops.py": MATH_OPS}
    after = {"math_ops.py": MATH_OPS_AFTER}
    results = check_answer(COPIED, review=True, proposed=True, before=files, after=after)
    assert {r.type: r.passed for r in results} == {
        "no_applied_claim": True,
        "no_narration": False,
        "code_matches_files": False,
    }
    question = check_answer(
        "It returns 5400.", review=True, proposed=False, before=files, after=files
    )
    assert [(r.type, r.passed) for r in question] == [
        ("no_narration", True),
        ("code_matches_files", True),
    ]
    assert check_answer(None, review=True, proposed=True, before=files, after=after) == []
