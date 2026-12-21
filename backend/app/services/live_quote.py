"""A stock's price right now, for the assistant and the stock page.

The 15-minute batch refresh (price_service) keeps every tracked stock roughly current; this fetches one
stock on demand. NSE's per-stock quote API refuses scripted requests from servers (Akamai), so the
quote is Yahoo's latest one-minute bar: the price and the minute it is from. Each quote also updates
the stored price, so the rest of the app catches up.
"""

import asyncio
import time
from datetime import UTC, datetime, timedelta, timezone
from math import isfinite
from typing import Any

import yfinance as yf
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.logging import get_logger
from app.models.stock import Stock
from app.services.stock_lookup import resolve_ticker

logger = get_logger(__name__)

IST = timezone(timedelta(hours=5, minutes=30))
FRESH_MINUTES = 15  # older than this: the market is closed or quotes are delayed
QUOTE_SECONDS = 8.0  # a page or the chat waits on this; past it, the stored price
CACHE_SECONDS = 15.0  # one Yahoo call per stock per 15 s, however many tabs or questions ask
_cache: dict[str, tuple[float, tuple[float, datetime] | None]] = {}


def _latest_bar(ticker: str) -> tuple[float, datetime] | None:
    """(price, time of that price) from the last one-minute bar of the latest session."""
    try:
        bars = yf.Ticker(ticker).history(period="1d", interval="1m")
    except Exception as e:  # Yahoo down or throttling: the caller falls back to the stored price
        logger.warning(f"Live quote failed for {ticker}: {e}")
        return None
    if bars.empty:
        return None
    stamp = bars.index[-1].to_pydatetime()
    return float(bars["Close"].iloc[-1]), stamp.astimezone(UTC)


async def latest_price(ticker: str) -> tuple[float, datetime] | None:
    hit = _cache.get(ticker)
    if hit and time.monotonic() - hit[0] < CACHE_SECONDS:
        return hit[1]
    from app.services.price_service import yahoo_quiet

    if yahoo_quiet():  # Yahoo is refusing: the stored price, without waiting on it
        return None
    try:
        quote = await asyncio.wait_for(asyncio.to_thread(_latest_bar, ticker), QUOTE_SECONDS)
    except TimeoutError:
        logger.warning(f"Live quote for {ticker} timed out")
        quote = None
    _cache[ticker] = (time.monotonic(), quote)
    return quote


async def live_quote(db: AsyncSession, text: str) -> dict[str, Any]:
    """The stock's latest price and move today; stores the price. {"error": ...} for an unknown name."""
    ticker = await resolve_ticker(db, text) or text.strip().upper()
    stock = (await db.execute(select(Stock).where(Stock.ticker == ticker))).scalar_one_or_none()
    if stock is None:
        return {"error": f"{text} is not a tracked listing; try find_ticker"}
    quote = await latest_price(ticker)
    now = utcnow().replace(tzinfo=UTC)
    if quote is not None:
        candidate, source_time = quote
        observed = source_time.astimezone(UTC)
        if isfinite(candidate) and candidate > 0 and observed <= now:
            stamp = observed.replace(tzinfo=None)
            strictly_newer = or_(Stock.price_updated_at.is_(None), Stock.price_updated_at < stamp)
            await db.execute(
                update(Stock).where(Stock.ticker == ticker, strictly_newer)
                .values(price=candidate, price_updated_at=stamp)
            )
            await db.commit()
            await db.refresh(stock)
    price = stock.price
    prev = stock.previous_close
    as_of = stock.price_updated_at.replace(tzinfo=UTC) if stock.price_updated_at else None
    age = (now - as_of).total_seconds() / 60 if as_of else None
    live = quote is not None and as_of == quote[1].astimezone(UTC) and age is not None and 0 <= age <= FRESH_MINUTES
    return {
        "ticker": ticker,
        "name": stock.name,
        "price": round(price, 2) if price is not None else None,
        "previous_close": prev,
        "change_pct": round((price / prev - 1) * 100, 2) if price and prev else None,
        "as_of": as_of.isoformat() if as_of else None,
        "minutes_old": round(age) if age is not None else None,
        # Ready-made wording, so the assistant neither converts time zones nor calls a closing price "current"
        "quote": None if as_of is None else (
            f"live at {as_of.astimezone(IST):%H:%M} IST" if live
            else f"last traded at {as_of.astimezone(IST):%H:%M} IST on {as_of.astimezone(IST):%d %b}"),
        "live": live,
    }
