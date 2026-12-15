"""Minute-by-minute prices in market hours for the stocks someone holds, watches or has an alert on.

The full price pass covers every tracked stock every few minutes; this one keeps the stocks people are looking at
within about a minute of Yahoo. It reads Yahoo's 1-minute bars, so each price carries the time Yahoo traded it,
not the time we asked: if Yahoo's data runs late, "as of" shows it, and the lag is measured and reported.
"""

import asyncio
import statistics
from datetime import UTC, datetime, timedelta
from math import isfinite

import sentry_sdk
from sqlalchemy import select, union
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import sleep_wall, utcnow
from app.core.logging import get_logger
from app.core.market_hours import nse_open
from app.models.portfolio import PortfolioPosition
from app.models.price_alert import PriceAlert
from app.models.stock import Stock
from app.models.watchlist import WatchlistItem

logger = get_logger(__name__)

LIVE_EVERY_SECONDS = 60
LIVE_LOCK_ID = 7_301_013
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
    ts, raw = points[-1]
    try:
        price = float(raw)
        raw_prev = entry.get("chartPreviousClose") or entry.get("previousClose")
        prev = float(raw_prev) if raw_prev else None
        at = datetime.fromtimestamp(ts, UTC).replace(tzinfo=None)
    except (TypeError, ValueError, OverflowError, OSError):
        return None
    if not isfinite(price) or price <= 0:
        return None
    return price, prev if prev and isfinite(prev) and prev > 0 else None, at


async def refresh_live(db: AsyncSession) -> int:
    """Update the watched stocks from Yahoo's 1-minute bars; returns how many got a price."""
    from app.services.notify import notify_slack
    from app.services.price_service import _trigger_price_alerts
    from app.services.yahoo_market import _spark

    tickers = await watched_tickers(db)
    if not tickers:
        return 0
    raw = await _spark(tickers, range_="1d", interval="1m")
    now = utcnow()
    quotes = {t: q for t in tickers if t in raw and (q := latest_minute(raw[t])) and q[2] <= now}
    if not quotes:
        return 0
    from app.services.nse_closes import fix_previous_closes

    prevs = await fix_previous_closes({t: q[1] for t, q in quotes.items()})
    quotes = {t: (q[0], prevs[t], q[2]) for t, q in quotes.items()}
    stocks = (await db.execute(select(Stock).where(Stock.ticker.in_(list(quotes))))).scalars().all()
    alert_prices = {}
    applied = 0
    for stock in stocks:
        price, prev, at = quotes[stock.ticker]
        if stock.price_updated_at and at < stock.price_updated_at:
            continue  # never step back to an older price than the full pass already stored
        stock.price, stock.price_updated_at = price, at
        if prev:
            stock.previous_close = prev
        applied += 1
        if now - at <= timedelta(minutes=5):
            alert_prices[stock.ticker] = price
    fired = await _trigger_price_alerts(db, alert_prices, now)
    await db.commit()
    for user_id, text in fired:
        await notify_slack(text, user_id)
    lags = [(now - at).total_seconds() for _, _, at in quotes.values()]
    last_lag.update(median_seconds=round(statistics.median(lags)), stocks=len(lags), measured_at=now.isoformat())
    return applied


async def run_periodic_live_prices() -> None:
    """Every minute while NSE trades; idle otherwise."""
    from app.core.database import AsyncSessionLocal, run_exclusive

    async def job() -> None:
        async with AsyncSessionLocal() as db:
            await refresh_live(db)

    while True:
        if nse_open():
            try:
                await run_exclusive(LIVE_LOCK_ID, job)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.error(f"Error in live price refresh: {e}", exc_info=True)
                sentry_sdk.capture_exception(e)
        await sleep_wall(LIVE_EVERY_SECONDS)
