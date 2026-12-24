"""Minute-by-minute prices in market hours for the stocks someone holds, watches or has an alert on.

The full price pass covers every tracked stock every few minutes; this one keeps the stocks people are looking at
within about a minute of Yahoo. It reads Yahoo's 1-minute bars, so each price carries the time Yahoo traded it,
not the time we asked: if Yahoo's data runs late, "as of" shows it, and the lag is measured and reported.
"""

import asyncio
import statistics
from datetime import UTC, datetime, timedelta
from math import isfinite

import httpx
import sentry_sdk
from sqlalchemy import or_, select, union, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import sleep_wall, utcnow
from app.core.logging import get_logger
from app.core.market_hours import nse_open
from app.models.portfolio import PortfolioPosition
from app.models.price_alert import PriceAlert
from app.models.stock import Stock
from app.models.watchlist import WatchlistItem
from app.services.price_service import quiet_yahoo

logger = get_logger(__name__)

LIVE_EVERY_SECONDS = 60
LIVE_LOCK_ID = 7_301_013
# Yahoo answering 429: wait this long, doubling while it keeps refusing, up to the cap; asking every minute keeps the block on
REFUSED_FIRST_WAIT = 15 * 60
REFUSED_MAX_WAIT = 60 * 60
# Median age of the latest Yahoo trade at the last live pass, so the app can say how live "live" is
last_lag: dict[str, float | int | str | None] = {"median_seconds": None, "stocks": 0, "measured_at": None}


async def watched_tickers(db: AsyncSession) -> list[str]:
    """Indian tickers held, watched or with a pending alert."""
    rows = await db.execute(union(
        select(PortfolioPosition.ticker),
        select(WatchlistItem.ticker),
        select(PriceAlert.ticker).where(PriceAlert.triggered_at.is_(None)),
    ))
    return sorted(t for (t,) in rows if t and t.endswith((".NS", ".BO")))


def latest_minute(entry: dict) -> tuple[float, float | None, datetime] | None:
    """(price, previous close, when it traded) from a 1-minute spark entry."""
    points = [(t, c) for t, c in zip(entry.get("timestamp") or [], entry.get("close") or [], strict=False) if c is not None]
    if not points:
        return None
    ts, price = points[-1]
    prev = entry.get("chartPreviousClose") or entry.get("previousClose")
    return float(price), float(prev) if prev else None, datetime.fromtimestamp(ts, UTC).replace(tzinfo=None)


async def refresh_live(db: AsyncSession) -> int:
    """Update the watched stocks from Yahoo's 1-minute bars; returns how many got a price."""
    from app.services.notify import notify_user
    from app.services.price_service import _trigger_price_alerts
    from app.services.yahoo_market import _spark

    tickers = await watched_tickers(db)
    if not tickers:
        return 0
    raw = await _spark(tickers, range_="1d", interval="1m")
    now = utcnow()
    quotes = {t: q for t in tickers if t in raw and (q := latest_minute(raw[t]))
              and isfinite(q[0]) and q[0] > 0 and q[2] <= now}
    if not quotes:
        return 0
    from app.services.nse_closes import fix_previous_closes

    prevs = await fix_previous_closes({t: q[1] for t, q in quotes.items()})
    quotes = {t: (q[0], prevs[t], q[2]) for t, q in quotes.items()}
    fresh: dict[str, float] = {}
    updated = 0
    for ticker, (price, prev, at) in sorted(quotes.items()):
        values = {"price": price, "price_updated_at": at}
        if prev and isfinite(prev) and prev > 0:
            values["previous_close"] = prev
        result = await db.execute(update(Stock).where(
            Stock.ticker == ticker, or_(Stock.price_updated_at.is_(None), Stock.price_updated_at < at),
        ).values(**values).returning(Stock.ticker))
        if result.scalar_one_or_none() is not None:
            updated += 1
            if now - at <= timedelta(minutes=15):
                fresh[ticker] = price
    fired = await _trigger_price_alerts(db, fresh, now)
    await db.commit()
    for user_id, text in fired:
        await notify_user(db, user_id, "Quantara price alert", text)
    lags = [(now - at).total_seconds() for _, _, at in quotes.values()]
    last_lag.update(median_seconds=round(statistics.median(lags)), stocks=len(lags), measured_at=now.isoformat())
    return updated


async def run_periodic_live_prices() -> None:
    """Every minute while NSE trades; idle otherwise."""
    from app.core.database import AsyncSessionLocal, run_exclusive

    async def job() -> None:
        async with AsyncSessionLocal() as db:
            await refresh_live(db)

    refused = 0
    while True:
        wait = LIVE_EVERY_SECONDS
        if nse_open():
            try:
                await run_exclusive(LIVE_LOCK_ID, job)
                refused = 0
            except asyncio.CancelledError:
                raise
            except Exception as e:
                if isinstance(e, httpx.HTTPStatusError) and e.response.status_code == 429:
                    refused += 1
                    wait = min(REFUSED_FIRST_WAIT * 2 ** (refused - 1), REFUSED_MAX_WAIT)
                    quiet_yahoo(timedelta(seconds=wait))  # page refreshes stop asking too
                    logger.warning(f"Yahoo refused live prices (429, {refused} in a row); next try in {wait // 60} min")
                else:
                    logger.error(f"Error in live price refresh: {e}", exc_info=True)
                    sentry_sdk.capture_exception(e)
        await sleep_wall(wait)
