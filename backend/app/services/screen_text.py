"""A stock screen described in words ("profitable mid caps with low debt"), turned into a screener formula.

The model only writes the formula; the caller checks it with app.services.screen_formula before anything runs.
"""

import json
from typing import Any

from openai import AsyncOpenAI, OpenAIError

from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger(__name__)

_PROMPT = """You turn a retail investor's description of a stock screen into a screener formula.
Fields (name: meaning):
{fields}
Grammar: field names, numbers, + - * /, comparisons > < >= <= = !=, and / or / not, and brackets. Percent fields are
plain numbers (ROE above 15% is roe > 15). Use only the listed fields. Rupee amounts are in crore: a large cap is
market_cap_cr > 100000, a mid cap 20000 to 100000, a small cap below 20000.
Reply as JSON: "formula" (the formula, at most 300 characters), "sort" (one of: {sorts}, with a leading "-" for
largest first, or null), "explanation" (one plain sentence on what the screen keeps, naming the numbers).
If the request asks for something no field covers, leave that part out and say so in the explanation."""


async def formula_from_text(text: str, fields: dict[str, str], sorts: list[str], api_key: str | None) -> dict[str, Any] | None:
    """{"formula", "sort", "explanation"} from the model, or None when it fails or replies without a formula."""
    prompt = _PROMPT.format(fields="\n".join(f"{k}: {v}" for k, v in fields.items()), sorts=", ".join(sorts))
    try:
        resp = await AsyncOpenAI(api_key=api_key or settings.openai_api_key, timeout=30.0).chat.completions.create(
            model=settings.openai_model, temperature=0, response_format={"type": "json_object"},
            messages=[{"role": "system", "content": prompt}, {"role": "user", "content": text}],
        )
        parsed = json.loads(resp.choices[0].message.content or "{}")
    except (OpenAIError, json.JSONDecodeError) as e:
        logger.warning(f"Screen from text failed: {type(e).__name__}")
        return None
    formula = str(parsed.get("formula") or "").strip() if isinstance(parsed, dict) else ""
    if not formula:
        return None
    return {"formula": formula[:300], "sort": str(parsed.get("sort") or "").strip() or None,
            "explanation": str(parsed.get("explanation") or "").strip()[:400]}
