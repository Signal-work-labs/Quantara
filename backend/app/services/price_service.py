"""Keep stock market data current: 15-minute quotes, daily fundamentals, and the background loop."""

import asyncio
import threading
from collections.abc import Callable
from datetime import UTC, datetime, time, timedelta
from math import isfinite
from typing import Any, TypeVar
from zoneinfo import ZoneInfo

import pandas as pd
import sentry_sdk
import yfinance as yf
from sqlalchemy import ColumnElement, func, or_, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession
from yfinance.exceptions import YFRateLimitError

from app.core.clock import sleep_wall, utcnow
from app.core.config import settings
from app.core.logging import get_logger
from app.core.market_hours import IST
from app.models.stock import Stock
from app.services.earnings import apply_nse_metrics
from app.services.notify import notify_user

logger = get_logger(__name__)

# Arbitrary app-wide key for the Postgres advisory lock guarding the price refresh.
PRICE_REFRESH_LOCK_ID = 7_301_002
PRICE_REFRESH_INTERVAL_SECONDS = 15 * 60
MARKET_HOURS_INTERVAL_SECONDS = 5 * 60  # every tracked stock; held and watched ones also go every minute (live_prices)
# With every NSE share tracked (~2,600), one Yahoo request for all of them gets throttled
PRICE_BATCH = 250
PRICE_BATCH_PAUSE_SECONDS = 2.0
FUNDAMENTALS_PER_PASS = 150  # ~2,600 stocks refresh daily in about 18 passes
RISK_SCORES_PER_PASS = 50
# A Yahoo call that never returned once held the refresh lock for 20 hours; give up and move on instead.
YAHOO_CALL_TIMEOUT_SECONDS = 120
PASS_TIMEOUT_SECONDS = 45 * 60  # a normal pass takes ~6 minutes, a slow one ~30
# No price for this long: delisted, renamed or merged. Asked about only on Sundays, in case it comes back.
DEAD_AFTER = timedelta(days=7)


def _alive(now: datetime) -> ColumnElement[bool]:
    """Stocks priced within DEAD_AFTER, or added since; every stock on Sundays."""
    if now.weekday() == 6:
        return true()
    cutoff = now - DEAD_AFTER
    return or_(Stock.price_updated_at >= cutoff, Stock.created_at >= cutoff)


_T = TypeVar("_T")


async def _yahoo(fn: Callable[..., _T], *args: Any) -> _T:
    """Run a blocking Yahoo call off the event loop, raising TimeoutError if it takes too long."""
    # shortcut: the abandoned thread runs on until Yahoo answers or drops it; fine while hangs are rare
    return await asyncio.wait_for(asyncio.to_thread(fn, *args), YAHOO_CALL_TIMEOUT_SECONDS)


# yf.download keeps its results in a module-wide dict it clears on every call, so two at once wipe each other's
_download_lock = threading.Lock()


def yf_download(*args: Any, **kwargs: Any) -> Any:
    """yf.download, one at a time across the app (a simulation and the price job otherwise clash)."""
    if not _download_lock.acquire(timeout=YAHOO_CALL_TIMEOUT_SECONDS):
        raise TimeoutError("another Yahoo download is still running")
    try:
        return yf.download(*args, **kwargs)
    finally:
        _download_lock.release()


Quote = tuple[float, float | None, datetime]

# While Yahoo refuses, every page that values a portfolio would queue on the download lock for nothing: after a
# pass that gets no quotes (or the live job's 429), refreshes use NSE's closes only, until this passes
YAHOO_QUIET = timedelta(minutes=15)
_yahoo_quiet_until: datetime | None = None


def quiet_yahoo(for_: timedelta = YAHOO_QUIET) -> None:
    global _yahoo_quiet_until
    _yahoo_quiet_until = max(_yahoo_quiet_until or utcnow(), utcnow() + for_)


def yahoo_quiet() -> bool:
    return _yahoo_quiet_until is not None and utcnow() < _yahoo_quiet_until
US_EASTERN = ZoneInfo("America/New_York")
ALERT_MAX_AGE = timedelta(minutes=30)


def fetch_quotes(tickers: list[str]) -> dict[str, Quote]:
    """Return completed daily closes with their exchange-session timestamp, in naive UTC."""
    if not tickers:
        return {}
    closes = yf_download(tickers, period="5d", interval="1d", auto_adjust=False, progress=False)["Close"]
    if isinstance(closes, pd.Series):
        closes = closes.to_frame(tickers[0])
    quotes: dict[str, Quote] = {}
    now = utcnow()
    for ticker in tickers:
        if ticker not in closes:
            continue
        indian = ticker.endswith((".NS", ".BO"))
        if not indian and "." in ticker:
            continue  # No supported session clock for this exchange.
        zone, closed = (IST, time(15, 30)) if indian else (US_EASTERN, time(16))
        valid: list[tuple[datetime, float]] = []
        for index, raw in closes[ticker].sort_index().dropna().items():
            stamp = pd.Timestamp(index)
            if pd.isna(stamp):
                continue
            day = stamp.tz_convert(zone).date() if stamp.tzinfo else stamp.date()
            observed = datetime.combine(day, closed, zone).astimezone(UTC).replace(tzinfo=None)
            price = float(raw)
            if observed <= now and day.weekday() < 5 and isfinite(price) and price > 0:
                valid.append((observed, price))
        if valid:
            observed, price = valid[-1]
            quotes[ticker] = (price, valid[-2][1] if len(valid) > 1 else None, observed)
    return quotes


async def _trigger_price_alerts(
    db: AsyncSession, prices: dict[str, float], now: datetime
) -> list[tuple[int, str]]:
    """Mark untriggered alerts whose condition holds at the fresh price (one-shot); returns (user ID, message)."""
    from app.models.price_alert import PriceAlert

    if not prices:
        return []
    pending = (
        await db.execute(
            select(PriceAlert).where(
                PriceAlert.triggered_at.is_(None), PriceAlert.ticker.in_(list(prices))
            )
        )
    ).scalars().all()
    fired = []
    for alert in pending:
        price = prices[alert.ticker]
        crossed = price >= alert.target_price if alert.direction == "above" else price <= alert.target_price
        if crossed:
            alert.triggered_at = now
            alert.triggered_price = price
            fired.append((alert.user_id, (
                f"Price alert: *{alert.ticker}* is {alert.direction} {alert.target_price:g} (now {price:g}). "
                f"{settings.frontend_url.rstrip('/')}/research/{alert.ticker}"
            )))
    return fired


async def refresh_prices(db: AsyncSession, tickers: list[str] | None = None) -> int:
    """Update price/previous_close for the given (default: all) stocks; returns how many changed."""
    stmt = select(Stock)
    if tickers is not None:  # asked for by name (a portfolio, a stock page): always tried
        stmt = stmt.where(Stock.ticker.in_([t.upper() for t in tickers]))
    else:
        stmt = stmt.where(_alive(utcnow()))
    stocks = (await db.execute(stmt)).scalars().all()
    if not stocks:
        return 0

    tickers_all = [s.ticker for s in stocks]
    quotes: dict[str, Quote] = {}
    # A page asking (named tickers) doesn't wait behind the all-stocks pass, which holds the download lock for
    # minutes: it takes the stored and NSE prices now, and the pass prices it anyway
    asked = not yahoo_quiet() and not (tickers is not None and _download_lock.locked())
    for start in range(0, len(tickers_all), PRICE_BATCH) if asked else ():
        if start:
            await asyncio.sleep(PRICE_BATCH_PAUSE_SECONDS)
        try:
            quotes.update(await _yahoo(fetch_quotes, tickers_all[start:start + PRICE_BATCH]))
        except Exception as e:  # one failed batch keeps the rest of the pass
            logger.warning(f"Price refresh batch {start // PRICE_BATCH + 1} failed: {e}")
    if asked and not quotes:  # 5 days of closes for none of them: Yahoo is refusing, not the stocks
        quiet_yahoo()
        logger.warning(f"Yahoo gave no prices; NSE closes only for {YAHOO_QUIET.seconds // 60} min")
    from app.services.nse_closes import fix_previous_closes

    now = utcnow()
    today_ist = now.replace(tzinfo=UTC).astimezone(IST).date()
    prevs = await fix_previous_closes(
        {t: q[1] for t, q in quotes.items() if q[2].replace(tzinfo=UTC).astimezone(IST).date() == today_ist},
        now.replace(tzinfo=UTC),
    )
    quotes = {t: (q[0], prevs.get(t, q[1]), q[2]) for t, q in quotes.items()}
    from app.services.nse_closes import missing_prices

    eod = await missing_prices([t for t in tickers_all if t not in quotes or quotes[t][2].replace(tzinfo=UTC).astimezone(IST).date() < today_ist])
    for ticker, quote in eod.items():
        if ticker not in quotes or quote[2] >= quotes[ticker][2]:
            quotes[ticker] = quote
    fresh: dict[str, float] = {}
    updated = 0
    for ticker, (price, previous, timestamp) in sorted(quotes.items()):
        if timestamp > now or not isfinite(price) or price <= 0:
            continue
        result = await db.execute(update(Stock).where(
            Stock.ticker == ticker, or_(Stock.price_updated_at.is_(None), Stock.price_updated_at < timestamp),
        ).values(price=price, previous_close=previous, price_updated_at=timestamp).returning(Stock.ticker))
        if result.scalar_one_or_none() is not None:
            updated += 1
            if timedelta(0) <= now - timestamp <= ALERT_MAX_AGE:
                fresh[ticker] = price
    fired = await _trigger_price_alerts(db, fresh, now)
    await db.commit()
    for user_id, text in fired:  # after the commit, so a Slack hiccup can't undo the trigger; the bell has it too
        await notify_user(db, user_id, "Quantara price alert", text)
    logger.info(f"Refreshed dated prices for {updated}/{len(stocks)} stocks")
    return updated


FUNDAMENTALS_MAX_AGE = timedelta(hours=24)

# Yahoo sector names -> the names the app uses (sector caps, peer grouping)
YAHOO_SECTORS = {
    "Consumer Cyclical": "Consumer Discretionary",
    "Consumer Defensive": "Consumer Staples",
    "Financial Services": "Financials",
    "Basic Materials": "Materials",
}


def fetch_fundamentals(ticker: str) -> dict[str, Any] | None:
    """Name, sector, industry, market cap, trailing P/E and beta from Yahoo; None if unavailable."""
    try:
        info = yf.Ticker(ticker).info or {}
    except YFRateLimitError:
        raise  # the caller stops its pass: every further lookup would be refused too
    except Exception as e:
        logger.warning(f"Fundamentals lookup failed for {ticker}: {e}")
        return None
    if not info.get("marketCap") and not info.get("longName"):
        return None
    sector = info.get("sector")
    return {
        "name": info.get("longName") or info.get("shortName"),
        "sector": YAHOO_SECTORS.get(sector, sector) if sector else None,
        "industry": info.get("industry"),
        "market_cap": info.get("marketCap"),
        "pe_ratio": _scaled(info.get("trailingPE"), 1),
        "beta": _scaled(info.get("beta"), 1),
        # Yahoo gives ROE, growth, margin and 1-year change as fractions, debt/equity as a percent and
        # dividend yield already in percent (yfinance >= 0.2.5); store percents and a D/E ratio
        "roe_pct": _scaled(info.get("returnOnEquity"), 100),
        "debt_to_equity": _scaled(info.get("debtToEquity"), 0.01),
        "revenue_growth_pct": _scaled(info.get("revenueGrowth"), 100),
        "profit_margin_pct": _scaled(info.get("profitMargins"), 100),
        "dividend_yield_pct": _scaled(info.get("dividendYield"), 1),
        "return_1y_pct": _scaled(info.get("52WeekChange"), 100),
    }


# Values no real company has: Yahoo's errors (a 175% dividend yield; a 15-million-% margin on ₹80 of revenue).
# Stored as None, which the refresh writes too, so an earlier junk value is cleared rather than kept.
IMPLAUSIBLE = {"dividend_yield_pct": 25.0, "profit_margin_pct": 1000.0}


def _plausible(data: dict[str, Any]) -> dict[str, Any]:
    return {k: None if k in IMPLAUSIBLE and v is not None and abs(v) > IMPLAUSIBLE[k] else v for k, v in data.items()}


def _scaled(value: Any, factor: float) -> float | None:
    """value * factor, rounded; None for missing or non-numeric values (Yahoo sometimes sends 'Infinity')."""
    try:
        result = float(value) * factor
    except (TypeError, ValueError):
        return None
    return round(result, 2) if result == result and abs(result) != float("inf") else None


EMPTY_RUN = 10  # this many stocks in a row with nothing from Yahoo: check Yahoo itself is answering
PROBE_TICKER = "AAPL"  # always has fundamentals on Yahoo


async def _yahoo_answers(reset: bool = False) -> bool:
    """Whether Yahoo returns fundamentals for a stock that always has them.

    yfinance caches one cookie and crumb per process. Once Yahoo rejects them ("Invalid Crumb"), every .info is an
    empty dict, logged but not raised, until they're cleared; reset clears them first.
    """
    if reset:
        from yfinance.data import YfData

        session = YfData()
        with session._cookie_lock:
            session._cookie = None
            session._crumb = None
    try:
        return await _yahoo(fetch_fundamentals, PROBE_TICKER) is not None
    except (TimeoutError, YFRateLimitError):
        return False


async def refresh_fundamentals(
    db: AsyncSession, max_age: timedelta = FUNDAMENTALS_MAX_AGE, limit: int = FUNDAMENTALS_PER_PASS
) -> int:
    """Refresh fundamentals for up to `limit` stocks not updated within `max_age`, never-fetched first.

    Only fields Yahoo returns are overwritten, so a missing P/E never erases a known one.
    """
    cutoff = utcnow() - max_age
    scope = (~Stock.ticker.like("%.NS") & ~Stock.ticker.like("%.BO")) if settings.stock_fundamentals_file else true()
    due = (
        await db.execute(
            select(Stock)
            .where(scope)
            .where(or_(Stock.fundamentals_updated_at.is_(None), Stock.fundamentals_updated_at < cutoff))
            .where(_alive(utcnow()))
            .order_by(Stock.fundamentals_updated_at.asc().nulls_first())
            .limit(limit)
        )
    ).scalars().all()
    updated = 0
    empty: list[Stock] = []  # Yahoo had nothing for these, in a row; stamped once Yahoo is shown to be answering
    for stock in due:
        try:
            data = await _yahoo(fetch_fundamentals, stock.ticker)
        except TimeoutError:
            logger.warning(f"Fundamentals for {stock.ticker} timed out")
            continue
        except YFRateLimitError:
            # Pressing on made Yahoo refuse the live prices too; the rest wait for the next pass
            logger.warning(f"Yahoo is rate limiting; fundamentals pass stopped after {updated}/{len(due)}")
            break
        if data is not None:
            for field, value in _plausible(data).items():
                if field == "industry" and stock.ticker.endswith(".NS"):
                    continue  # NSE's own grouping (stock_directory) decides Indian peers, not Yahoo's
                if value is not None or (field in IMPLAUSIBLE and data[field] is not None):
                    setattr(stock, field, value)
            updated += 1
        if stock.ticker.endswith(".NS"):
            await apply_nse_metrics(db, stock)  # the company's own filings win over Yahoo's figures
        if data is None:
            empty.append(stock)
            if len(empty) < EMPTY_RUN:
                continue
            if not await _yahoo_answers():
                if not await _yahoo_answers(reset=True):
                    logger.warning(f"Yahoo refuses this process's session; fundamentals pass stopped after {updated}")
                    empty = []  # unstamped: asked again next pass
                    break
                empty = []  # fetched with the broken session: left unstamped, so the next pass asks again
                continue
        # Stamped even when Yahoo has nothing (often SME stocks): left unstamped it went first again every pass,
        # and 445 such stocks filled every batch, so held stocks went 5 days without fresh fundamentals
        for done in (*empty, stock):
            done.fundamentals_updated_at = utcnow()
        empty = []
    for done in empty:  # shortcut: a session that broke in the pass's last few lookups still stamps them
        done.fundamentals_updated_at = utcnow()
    await db.commit()
    if due:
        logger.info(f"Refreshed fundamentals for {updated}/{len(due)} stocks")
    return updated


async def score_unrated_stocks(db: AsyncSession, limit: int = RISK_SCORES_PER_PASS) -> int:
    """Compute a real risk score for stocks that have none yet; returns how many were scored.

    Picks a random few per pass so a ticker whose data keeps failing can't starve the rest.
    """
    from app.core.config import settings
    from app.services.llm_orchestrator import has_price_history, run_risk_pipeline

    unrated = (
        await db.execute(
            select(Stock).where(Stock.risk_score.is_(None))
            .order_by(Stock.price.is_(None), func.random())  # stocks with a price first: those can be scored
            .limit(limit)
        )
    ).scalars().all()
    scored = 0
    for stock in unrated:
        try:
            state = await run_risk_pipeline(db, stock.ticker, settings.sec_user_agent)
        except Exception as e:
            logger.warning(f"Risk scoring failed for {stock.ticker}: {e}")
            continue
        score = state.get("risk_classification", {}).get("risk_score")
        if score is not None and has_price_history(state):
            stock.risk_score = score
            scored += 1
    await db.commit()
    return scored


TECHNICALS_MAX_AGE = timedelta(hours=20)  # once a day, after the previous session's close is in


def fetch_year_history(tickers: list[str]) -> dict[str, tuple[list[float], list[float]]]:
    """{ticker: (closes, volumes)} over a year from one batched Yahoo download; missing tickers omitted."""
    frame = yf_download(tickers, period="1y", interval="1d", auto_adjust=False, progress=False)
    out: dict[str, tuple[list[float], list[float]]] = {}
    for t in tickers:
        if ("Close", t) not in frame or ("Volume", t) not in frame:
            continue
        rows = frame[[("Close", t), ("Volume", t)]].dropna(subset=[("Close", t)])
        if not rows.empty:
            out[t] = (rows[("Close", t)].astype(float).tolist(), rows[("Volume", t)].astype(float).tolist())
    return out


async def refresh_technicals(db: AsyncSession, max_age: timedelta = TECHNICALS_MAX_AGE) -> int:
    """Daily RSI, moving-average gaps, 52-week position and turnover for stale stocks; returns how many updated."""
    from app.services.technicals import screener_snapshot

    cutoff = utcnow() - max_age
    stocks = (await db.execute(
        select(Stock).where(Stock.price.is_not(None))
        .where((Stock.technicals_updated_at.is_(None)) | (Stock.technicals_updated_at < cutoff))
    )).scalars().all()
    if not stocks:
        return 0
    by_ticker = {s.ticker: s for s in stocks}
    tickers = list(by_ticker)
    updated = 0
    for start in range(0, len(tickers), PRICE_BATCH):
        if start:
            await asyncio.sleep(PRICE_BATCH_PAUSE_SECONDS)
        batch = tickers[start:start + PRICE_BATCH]
        try:
            history = await _yahoo(fetch_year_history, batch)
        except Exception as e:  # one failed batch keeps the rest of the pass
            logger.warning(f"Technicals batch {start // PRICE_BATCH + 1} failed: {e}")
            continue
        now = utcnow()
        for ticker in batch:
            stock = by_ticker[ticker]
            snapshot = screener_snapshot(*history[ticker]) if ticker in history else None
            for key, value in (snapshot or {}).items():
                setattr(stock, key, value)
            stock.technicals_updated_at = now  # also when Yahoo had too little history: retry tomorrow
            updated += snapshot is not None
        await db.commit()
    logger.info(f"Refreshed technicals for {updated}/{len(stocks)} stocks")
    return updated


async def refresh_pass(db: AsyncSession) -> None:
    """One scheduled pass: prices and NAVs always; the per-stock Yahoo work only outside market hours."""
    from app.core.market_hours import nse_open
    from app.services.fund_holdings import refresh_fund_holdings
    from app.services.fund_returns import refresh_fund_returns
    from app.services.mutual_funds import refresh_funds
    from app.services.portfolio_history import snapshot_values
    from app.services.sourced_fundamentals import refresh_sourced_fundamentals
    from app.services.statements import refresh_statements
    from app.services.verdict_tracking import snapshot_verdicts

    await refresh_sourced_fundamentals(db)
    await refresh_prices(db)
    await refresh_funds(db)  # configured NAV feed; no-op unless 6 hours have passed
    await refresh_fund_holdings(db)  # what held funds own; no-op unless a fund wasn't checked this week
    await refresh_fund_returns(db)  # held funds' peers' track records, weekly, 100 per pass
    # One Yahoo request per stock: in market hours, passes come every 5 minutes and this load got the server
    # rate limited, live prices included. The ~70 passes outside market hours cover every stock daily.
    if not nse_open():
        await refresh_fundamentals(db)  # source-configured India listings are excluded
        await refresh_technicals(db)  # no-op until a day has passed
        await score_unrated_stocks(db)
        await refresh_statements(db)  # weekly per stock, 50 per pass
    await snapshot_verdicts(db)  # once a day in effect: later runs that day add nothing
    await snapshot_values(db)  # rewrites today's row, so the day ends on its closing value


async def run_periodic_price_refresh(interval_seconds: int = PRICE_REFRESH_INTERVAL_SECONDS) -> None:
    """Background loop; one worker refreshes at a time via an advisory lock."""
    from app.core.database import AsyncSessionLocal, run_exclusive

    async def _job() -> None:
        async with AsyncSessionLocal() as db:
            await refresh_pass(db)

    while True:
        try:
            await asyncio.wait_for(run_exclusive(PRICE_REFRESH_LOCK_ID, _job), PASS_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error(f"Error in price refresh: {e}", exc_info=True)
            sentry_sdk.capture_exception(e)  # no-op when Sentry is not configured
        from app.core.market_hours import nse_open

        await sleep_wall(min(interval_seconds, MARKET_HOURS_INTERVAL_SECONDS) if nse_open() else interval_seconds)
