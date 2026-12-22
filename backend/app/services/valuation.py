"""P/E and P/B over time against their own medians, for NSE stocks: each close over the trailing-year EPS (or the book
value per share) known at that date.

EPS comes from the company's quarterly filings: NSE's older results API (XBRL from 2019 to Dec 2024), then the
integrated filings stored in quarterly_results (2025 on). A quarter's EPS counts from its quarter end, as Screener
does, though results arrive up to two months later.
"""

import time
from datetime import date, timedelta
from statistics import median
from typing import Any
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.models.quarterly_result import QuarterlyEps
from app.providers import filing as filing_provider
from app.services import earnings, nse_market

logger = get_logger(__name__)

QUARTERLY_PATH = "api/corporates-financial-results?index=equities&symbol={symbol}&period=Quarterly"
# A trailing year stands in for 15 months at most: bridges NSE's missing Mar 2025 quarter between its two APIs
STALE_AFTER = timedelta(days=456)
OLDEST = date(2019, 1, 1)  # earlier filings have no XBRL
QUARTER = timedelta(days=92)
REFETCH_SECONDS = 24 * 3600
_fetched: dict[tuple[str, bool], float] = {}  # (ticker, consolidated) -> when NSE's quarter list was last read

Quarter = tuple[date, float | None]  # (quarter end, EPS)


async def store_past_eps(db: AsyncSession, ticker: str, consolidated: bool, now: float | None = None) -> None:
    """Store the EPS of every older-API quarter not stored yet; reads NSE's list at most once a day per stock."""
    now = now or time.monotonic()
    if now - _fetched.get((ticker, consolidated), -REFETCH_SECONDS) < REFETCH_SECONDS:
        return
    _fetched[(ticker, consolidated)] = now  # shortcut: per process, so a restart reads the list again
    have = set((await db.execute(select(QuarterlyEps.quarter_end).where(
        QuarterlyEps.ticker == ticker, QuarterlyEps.consolidated == consolidated, QuarterlyEps.book_read))).scalars())
    rows = await nse_market.nse_json(QUARTERLY_PATH.format(symbol=quote(ticker.removesuffix(".NS"), safe="")), ttl=0)
    links = earnings.pick_annual(rows if isinstance(rows, list) else [], consolidated)  # newest filing per period end
    for quarter_end, url in sorted(links.items()):
        if quarter_end in have or quarter_end < OLDEST:
            continue
        try:
            body, _, _ = await filing_provider._download(url, allowed_hosts=earnings.NSE_FILING_HOSTS,
                                                         max_bytes=earnings.MAX_XBRL_BYTES)
        except filing_provider.FilingError as e:
            logger.warning(f"Quarter XBRL unavailable for {ticker} {quarter_end}: {e}")
            continue  # tried again tomorrow
        figures = parse_past_quarter(body.decode("utf-8-sig", errors="replace"))
        await db.execute(insert(QuarterlyEps).values(ticker=ticker, quarter_end=quarter_end, consolidated=consolidated,
                                                     book_read=True, **figures)
                         .on_conflict_do_update(index_elements=["ticker", "quarter_end", "consolidated"],
                                                set_={"book": figures["book"], "shares": figures["shares"], "book_read": True}))
    await db.commit()


def parse_past_quarter(xml: str) -> dict[str, float | None]:
    """EPS, shares (paid-up capital over face value) and, at half-year and year ends, shareholders' equity.

    Before 2023 most filings give equity only at the year end, as share capital plus reserves; banks always do.
    """
    capital, face = earnings._value(xml, ("PaidUpValueOfEquityShareCapital",)), earnings._value(xml, ("FaceValueOfEquityShareCapital",))
    reserves = earnings._value(xml, ("ReserveExcludingRevaluationReserves",), "FourD")
    book = earnings._value(xml, ("EquityAttributableToOwnersOfParent",), "OneI") or (
        capital + reserves if capital and reserves else None)
    return {"eps": earnings._value(xml, earnings._EPS_TAGS), "book": book,
            "shares": capital / face if capital and face and face > 0 else None}


async def preload_past_eps(db: AsyncSession, tickers: list[str]) -> int:
    """Store past EPS for these NSE stocks ahead of their first P/E chart; returns how many were read."""
    from app.models.quarterly_result import QuarterlyResult

    done = 0
    for ticker in [t for t in tickers if t.endswith(".NS")]:
        # Same basis the chart uses: the latest filing's (consolidated when nothing is filed yet)
        latest = (await db.execute(select(QuarterlyResult.consolidated).where(QuarterlyResult.ticker == ticker)
                                   .order_by(QuarterlyResult.quarter_end.desc()).limit(1))).scalar()
        try:
            await store_past_eps(db, ticker, True if latest is None else latest)
            done += 1
        except Exception as e:  # NSE down for one stock: the chart reads it on first open instead
            logger.warning(f"Past EPS preload failed for {ticker}: {e}")
            await db.rollback()
    return done


def eps_steps(quarters: list[Quarter]) -> list[tuple[date, float]]:
    """(quarter end, trailing-year EPS) oldest first, for each run of four quarters in a row that all have EPS."""
    newest_first = sorted(quarters, reverse=True)
    steps = []
    for i in range(len(newest_first) - 3):
        year = newest_first[i:i + 4]
        if 250 <= (year[0][0] - year[3][0]).days <= 290 and all(eps is not None for _, eps in year):
            steps.append((year[0][0], sum(eps or 0 for _, eps in year)))
    return sorted(steps)


def book_steps(books: list[tuple[date, float | None, float | None]]) -> list[tuple[date, float]]:
    """(date, book value per share) oldest first, from (date, equity, shares); a filing without shares uses the last known."""
    steps, shares = [], None
    for day, book, count in sorted(books):
        shares = count or shares
        if book is not None and shares:
            steps.append((day, book / shares))
    return steps


def pe_series(closes: list[tuple[date, float]], steps: list[tuple[date, float]],
              splits: list[tuple[date, float]]) -> list[tuple[date, float | None, float | None]]:
    """(date, P/E, EPS) for each close; P/E is None where no EPS is recent enough or it isn't positive.

    Closes are split-adjusted and filings aren't, so EPS reported before a split or bonus is divided by its ratio.
    shortcut: a bonus between the quarter end and the filing is often already in the filed EPS; divided twice then
    """
    out: list[tuple[date, float | None, float | None]] = []
    for day, close in closes:
        known = [(end, eps) for end, eps in steps if end <= day]
        if not known or day - known[-1][0] > STALE_AFTER:
            out.append((day, None, None))
            continue
        end, eps = known[-1]
        for when, ratio in splits:
            if when > end and ratio > 0:
                eps /= ratio
        out.append((day, round(close / eps, 2) if eps > 0 else None, round(eps, 2)))
    return out


def bridged(steps: list[tuple[date, float]]) -> list[tuple[date, date]]:
    """(held from, until) wherever a missing quarter leaves one trailing year standing in for more than a quarter."""
    return [(a, b) for (a, _), (b, _) in zip(steps, steps[1:], strict=False) if 100 < (b - a).days and b - a <= STALE_AFTER]


def stood_in(day: date, bridges: list[tuple[date, date]]) -> bool:
    """True once the missing quarter would have ended: its year is the older one standing in."""
    return any(a + QUARTER < day < b for a, b in bridges)


def median_pe(points: list[tuple[date, float | None, float | None]]) -> float | None:
    """Median of the ratio column; pe_series over book_steps gives P/B, so this serves both."""
    values = [pe for _, pe, _ in points if pe is not None]
    return round(median(values), 1) if values else None


def yahoo_closes(ticker: str, period: str, interval: str) -> tuple[list[tuple[date, float]], list[tuple[date, float]]]:
    """Split-adjusted closes (not dividend-adjusted, so P/E uses the price paid) and every split the stock has had."""
    import yfinance as yf

    stock = yf.Ticker(ticker)
    frame: Any = stock.history(period=period, interval=interval, auto_adjust=False)
    if "Close" not in frame:
        return [], []
    closes = [(ts.date(), float(v)) for ts, v in frame["Close"].dropna().items()]
    return closes, [(ts.date(), float(v)) for ts, v in stock.splits.items() if v > 0]
