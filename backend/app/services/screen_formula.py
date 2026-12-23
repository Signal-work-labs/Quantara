"""A screener formula such as `roe > 15 and pe < 20 and (roce - roe) > 2`, turned into a SQL condition.

Only the named fields, numbers, + - * /, comparisons, and/or/not and brackets are accepted; anything else is a
ValueError with a message for the user. The text never reaches SQL: each token maps to a column or a bound value.
"""

import re
from typing import Any

from sqlalchemy import and_, func, literal, not_, or_

MAX_LENGTH = 300
_TOKEN = re.compile(r"\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(>=|<=|!=|==|[-+*/()<>=]))")
_COMPARE = {">": "__gt__", "<": "__lt__", ">=": "__ge__", "<=": "__le__", "=": "__eq__", "==": "__eq__", "!=": "__ne__"}


def tokens(text: str) -> list[str]:
    out, at = [], 0
    text = text.strip()
    while at < len(text):
        m = _TOKEN.match(text, at)
        if not m or m.end() == at:
            raise ValueError(f"Can't read the formula at \"{text[at:at + 10]}\"")
        out.append(m.group(m.lastindex or 0).lower())
        at = m.end()
    return out


def parse(text: str, fields: dict[str, Any]) -> Any:
    """The SQL condition for `text`, with `fields` mapping each allowed name to its column."""
    if len(text) > MAX_LENGTH:
        raise ValueError(f"Keep the formula under {MAX_LENGTH} characters")
    toks, pos = tokens(text), 0
    if not toks:
        raise ValueError("The formula is empty")

    def peek() -> str | None:
        return toks[pos] if pos < len(toks) else None

    def take() -> str:
        nonlocal pos
        if pos >= len(toks):
            raise ValueError("The formula ends too early")
        pos += 1
        return toks[pos - 1]

    # Each rule returns (expression, is_condition) so "roe and 5" or "roe > (pe > 3)" are caught
    def either() -> tuple[Any, bool]:
        left = both()
        while peek() == "or":
            take()
            left = (or_(need(left, True), need(both(), True)), True)
        return left

    def both() -> tuple[Any, bool]:
        left = negated()
        while peek() == "and":
            take()
            left = (and_(need(left, True), need(negated(), True)), True)
        return left

    def negated() -> tuple[Any, bool]:
        if peek() == "not":
            take()
            return not_(need(negated(), True)), True
        return compared()

    def compared() -> tuple[Any, bool]:
        left = summed()
        if peek() in _COMPARE:
            op = take()
            right = summed()
            return getattr(need(left, False), _COMPARE[op])(need(right, False)), True
        return left

    def summed() -> tuple[Any, bool]:
        left = multiplied()
        while peek() in ("+", "-"):
            op = take()
            right = need(multiplied(), False)
            left = (need(left, False) + right if op == "+" else need(left, False) - right, False)
        return left

    def multiplied() -> tuple[Any, bool]:
        left = single()
        while peek() in ("*", "/"):
            op = take()
            right = need(single(), False)
            # Divide by zero gives no value (the stock drops out) rather than a database error
            left = (need(left, False) * right if op == "*" else need(left, False) / func.nullif(right, 0), False)
        return left

    def single() -> tuple[Any, bool]:
        tok = take()
        if tok == "(":
            inner = either()
            if take() != ")":
                raise ValueError("A bracket isn't closed")
            return inner
        if tok == "-":
            return -need(single(), False), False
        if tok[0].isdigit():
            return literal(float(tok)), False
        if tok in fields:
            return fields[tok], False
        raise ValueError(f"Unknown field \"{tok}\". Try: {', '.join(sorted(fields))}")

    def need(part: tuple[Any, bool], condition: bool) -> Any:
        expr, is_condition = part
        if is_condition != condition:
            raise ValueError("Compare a number with > < = (e.g. roe > 15)" if condition
                             else "and/or join comparisons, not numbers")
        return expr

    result = need(either(), True)
    if pos != len(toks):
        raise ValueError(f"Unexpected \"{toks[pos]}\"")
    return result
