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
If the request asks for something no field covers, leave that part out and say so in the explanation.
Join conditions with and / or, never with * or +. Never put a minus sign in front of a field. Sort is one field name.
Examples (request -> JSON):
"quality large caps" -> {{"formula": "roe > 15 and roce > 15 and market_cap_cr > 100000", "sort": "-roe", "explanation": "ROE and ROCE above 15% in companies worth over 1,00,000 crore."}}
"stocks within 5% of their 52-week high" -> {{"formula": "from_high >= -5", "sort": "-from_high", "explanation": "Within 5% of the 52-week high."}}
"oversold stocks" -> {{"formula": "rsi < 30", "sort": "rsi", "explanation": "14-day RSI below 30."}}
"low risk companies where promoters bought more" -> {{"formula": "promoter_change > 0 and risk < 40", "sort": "-promoter_change", "explanation": "Promoter holding up last quarter and a risk score under 40."}}
"cheap small caps" -> {{"formula": "pe < 15 and market_cap_cr < 20000", "sort": "pe", "explanation": "P/E under 15 in companies worth under 20,000 crore."}}"""


async def formula_from_text(text: str, fields: dict[str, str], sorts: list[str], api_key: str | None) -> dict[str, Any] | None:
    """{"formula", "sort", "explanation"} from the local model when one is set (settings.screen_llm_url), else or
    when it fails from OpenAI; None when neither gives a formula."""
    prompt = _PROMPT.format(fields="\n".join(f"{k}: {v}" for k, v in fields.items()), sorts=", ".join(sorts))
    if settings.screen_llm_url:
        local = AsyncOpenAI(base_url=settings.screen_llm_url, api_key="local", timeout=120.0)  # CPU-only: slow
        if out := await _ask(local, settings.screen_llm_model, prompt, text):
            return out
    return await _ask(AsyncOpenAI(api_key=api_key or settings.openai_api_key, timeout=30.0), settings.openai_model, prompt, text)


async def _ask(client: AsyncOpenAI, model: str, prompt: str, text: str) -> dict[str, Any] | None:
    try:
        resp = await client.chat.completions.create(
            model=model, temperature=0, response_format={"type": "json_object"},
            messages=[{"role": "system", "content": prompt}, {"role": "user", "content": text}],
        )
        parsed = json.loads(resp.choices[0].message.content or "{}")
    except (OpenAIError, json.JSONDecodeError) as e:
        logger.warning(f"Screen from text failed ({model}): {type(e).__name__}")
        return None
    formula = str(parsed.get("formula") or "").strip() if isinstance(parsed, dict) else ""
    if not formula:
        return None
    return {"formula": formula[:300], "sort": str(parsed.get("sort") or "").strip() or None,
            "explanation": str(parsed.get("explanation") or "").strip()[:400]}
