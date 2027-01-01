"""Saved screens in the daily digest: stocks that newly match a screen, and stocks that no longer do.

Each screen is run through the same search the screener page uses. The matches are kept in Redis with the day,
so a digest retried later that day compares against the same earlier list and repeats the same news.
"""

import inspect
import json
from datetime import date

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.logging import get_logger
from app.models.saved_screen import SavedScreen

logger = get_logger(__name__)

# shortcut: a screen matching more than this is skipped, since its first page reshuffles daily; page through if wanted
MAX_MATCHES = 200
NAMES_PER_LINE = 8
KEY = "screen:matches:{}"
KEY_TTL = 30 * 86400


def search_params(filters: dict[str, str], sort: str) -> dict:
    """A saved screen's filters as /stocks/search arguments, the way the screener page sends them.

    Filters are user input: only the search's own numeric bounds are passed, and a value that isn't a number is dropped.
    """
    from app.api.v1.research import search_stocks

    numeric = {name for name, p in inspect.signature(search_stocks).parameters.items()
               if name.endswith(("_min", "_max", "_cr"))}
    params: dict = {}
    for key, value in filters.items():
        if key in numeric:
            try:
                params[key] = float(value)
            except (TypeError, ValueError):
                continue
    market = filters.get("_market")
    if market in ("us", "india"):
        params["market"] = market
    for key, name, off in (("_pe", "pe_max", 50), ("_beta", "beta_max", 2.0)):
        try:
            if float(filters.get(key) or off) < off:
                params[name] = float(filters[key])
        except ValueError:
            pass
    if filters.get("_signals"):
        params["signals"] = filters["_signals"]
    group = filters.get("_group") or ""
    if ":" in group:
        kind, name = group.split(":", 1)
        params["industry" if kind == "industry" else "sector"] = name
    if filters.get("_formula"):
        params["formula"] = filters["_formula"]
    if sort:
        params["sort"] = sort
    return params


async def _matches(db: AsyncSession, user: dict, screen: SavedScreen) -> dict[str, str] | None:
    """Ticker -> name for every stock the screen matches now; None when it can't be compared (too many, no filters, a bad formula)."""
    from fastapi import HTTPException

    from app.api.v1.research import search_stocks

    params = search_params(screen.filters, screen.sort)
    if not set(params) - {"market", "sort"}:
        return None  # no data filter: the search lists the whole directory
    try:
        found = await search_stocks(current_user=user, db=db, **params, limit=MAX_MATCHES, offset=0)
    except HTTPException:
        return None
    if found.total_count > MAX_MATCHES:
        return None
    return {s.ticker: s.name or s.ticker for s in found.stocks}


def _names(names: list[str]) -> str:
    shown = ", ".join(names[:NAMES_PER_LINE])
    return shown + (f" and {len(names) - NAMES_PER_LINE} more" if len(names) > NAMES_PER_LINE else "")


async def screen_section(db: AsyncSession, redis: Redis, user_id: int, today: date) -> str | None:
    """"Your screens" for one user's digest; None when none of their screens changed."""
    from app.core.dependencies import user_dict
    from app.models.user import User

    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        return None
    screens = (await db.execute(select(SavedScreen).where(SavedScreen.user_id == user_id).order_by(SavedScreen.name))).scalars().all()
    lines = []
    for screen in screens:
        now = await _matches(db, user_dict(user), screen)
        if now is None:
            continue
        key = KEY.format(screen.id)
        stored = json.loads(await redis.get(key) or "null")
        # Same day: compare with the list before today's, so a retried digest repeats the same changes
        before = (stored["before"] if stored["day"] == today.isoformat() else stored["now"]) if stored else None
        await redis.set(key, json.dumps({"day": today.isoformat(), "before": before, "now": now}), ex=KEY_TTL)
        if before is None:
            continue  # first run: nothing to compare with yet
        joined = sorted((t for t in now if t not in before), key=lambda t: now[t])
        left = sorted((t for t in before if t not in now), key=lambda t: before[t])
        if joined or left:
            parts = ([f"new: {_names([now[t] for t in joined])}"] if joined else []) \
                + ([f"no longer: {_names([before[t] for t in left])}"] if left else [])
            lines.append(f"{screen.name}: " + "; ".join(parts))
    if not lines:
        return None
    url = f"{settings.frontend_url.rstrip('/')}/explorer"
    return f"*<{url}|Your screens>*\n" + "\n".join(f"• {line}" for line in lines)
