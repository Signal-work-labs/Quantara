import pytest
from sqlalchemy import column
from sqlalchemy.dialects import postgresql

from app.services.screen_formula import parse

FIELDS = {"roe": column("roe"), "pe": column("pe"), "roce": column("roce")}


def sql(text: str) -> str:
    return str(parse(text, FIELDS).compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))


def test_comparisons_arithmetic_and_precedence():
    assert sql("roe > 15 and pe < 20") == "roe > 15.0 AND pe < 20.0"
    assert sql("ROE - roce >= 2 or not pe = 0") == "roe - roce >= 2.0 OR pe != 0.0"
    assert sql("(roe > 1 or pe > 2) and roce > 3") == "(roe > 1.0 OR pe > 2.0) AND roce > 3.0"
    assert "nullif(pe, 0)" in sql("roe / pe > 1")  # x/0 drops the stock instead of failing
    assert sql("-pe < -5") == "-pe < -5.0"


@pytest.mark.parametrize("text, message", [
    ("roe", "Compare a number"),
    ("roe > 15 and 5", "Compare a number"),
    ("(roe > 1) + 2 > 0", "not numbers"),
    ("price > 5", "Unknown field \"price\""),
    ("roe > 15; drop table stocks", "Can't read"),
    ("roe > (15", "ends too early"),
    ("roe > 15)", "Unexpected"),
    ("", "empty"),
    ("roe > 1 and " * 40, "under 300"),
])
def test_bad_formulas_say_what_is_wrong(text, message):
    with pytest.raises(ValueError, match=message):
        parse(text, FIELDS)
