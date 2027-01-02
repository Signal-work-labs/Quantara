"""Verdicts for a stock, a daily record of them, and how each verdict's stocks went on to do.

The record starts on the first snapshot: past verdicts can't be rebuilt honestly, since a research
report generated now would see what happened after the date it is meant to judge.
"""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.logging import get_logger
from app.models.signal import Signal
from app.models.stock import Stock
from app.models.verdict_snapshot import VerdictSnapshot
from app.services.recommendation_engine import (
    RecommendationEngine,
    RecommendationScore,
    signal_score,
)

logger = get_logger(__name__)
engine = RecommendationEngine()

RISK_LEVELS = ("Conservative", "Moderate", "Aggressive")
DEFAULT_TOLERANCE = 60.0
SCORE_PARTS = ("research_score", "signal_score", "risk_alignment_score", "macro_fit_score")
# A snapshot price within this many days after the horizon counts (weekends, days the job didn't run)
PRICE_LOOKAHEAD_DAYS = 7
# Numbers-only verdicts are free, so they're recorded for the largest NSE stocks too, not just those with
# reports: a few dozen reported stocks can't show whether the verdicts work. Moderate profile only.
DATA_UNIVERSE = 500
DATA_RISK_LEVEL = "Moderate"
Basis = Literal["ai", "data"]


@dataclass
class StockVerdict:
    verdict: str
    final_score: float
    reasons: list[str]
    scores: RecommendationScore | None = None


async def verdict_for(db: AsyncSession, stock: Stock, risk_level: str, tolerance: float | None) -> StockVerdict | None:
    """Buy / Hold / Avoid for one stock and risk profile; None until it has research and risk scores."""
    if stock.research_score is None or stock.risk_score is None:
        return None
    signals = (await db.execute(select(Signal.strength, Signal.data).where(Signal.ticker == stock.ticker))).all()
    [rec] = engine.rank_recommendations(
        [{"ticker": stock.ticker, "sector": stock.sector or "Unknown", "risk_score": stock.risk_score,
          "research_score": stock.research_score, "signal_score": signal_score([tuple(r) for r in signals])}],
        risk_level,
        tolerance if tolerance is not None else DEFAULT_TOLERANCE,
        top_n=1,
    )
    label, reasons = engine.verdict(rec.scores)
    return StockVerdict(label, rec.scores.final_score, reasons, rec.scores)


async def snapshot_verdicts(db: AsyncSession, day: date | None = None) -> int:
    """Record today's verdict and price for every rated stock and risk profile; repeat runs add nothing."""
    day = day or date.today()
    stocks = (await db.execute(
        select(Stock).where(Stock.research_score.is_not(None), Stock.risk_score.is_not(None), Stock.price.is_not(None))
    )).scalars().all()
    rows = []
    for stock in stocks:
        for level in RISK_LEVELS:
            v = await verdict_for(db, stock, level, None)
            if v is not None:
                rows.append({"day": day, "ticker": stock.ticker, "risk_level": level, "verdict": v.verdict,
                             "final_score": round(v.final_score, 2), "price": stock.price,
                             **{part: round(getattr(v.scores, part), 2) for part in SCORE_PARTS if v.scores}})
    if rows:
        await db.execute(insert(VerdictSnapshot).values(rows).on_conflict_do_nothing(constraint="uq_verdict_snapshot_day"))
        await db.commit()
    return len(rows) + await snapshot_data_verdicts(db, day)


async def snapshot_data_verdicts(db: AsyncSession, day: date) -> int:
    """Record the numbers-only verdict (the stock page's call without a report) for the largest NSE stocks, once a day."""
    from app.services.stock_call import live_data_call

    if await db.scalar(select(VerdictSnapshot.id).where(VerdictSnapshot.day == day, VerdictSnapshot.basis == "data").limit(1)):
        return 0
    stocks = (await db.execute(
        select(Stock).where(Stock.ticker.like("%.NS"), Stock.market_cap.is_not(None), Stock.price > 0,
                            Stock.price_updated_at > utcnow() - timedelta(days=PRICE_LOOKAHEAD_DAYS))
        .order_by(Stock.market_cap.desc()).limit(DATA_UNIVERSE)
    )).scalars().all()
    signals: dict[str, list[tuple]] = defaultdict(list)
    for ticker, strength, data in (await db.execute(
            select(Signal.ticker, Signal.strength, Signal.data).where(Signal.ticker.in_([s.ticker for s in stocks])))).all():
        signals[ticker].append((strength, data))
    rows = []
    for stock in stocks:
        call = live_data_call(stock, DATA_RISK_LEVEL, signal_score(signals[stock.ticker]))
        if call.score is not None and call.verdict in ("Buy", "Hold", "Avoid"):
            rows.append({"day": day, "ticker": stock.ticker, "risk_level": DATA_RISK_LEVEL, "basis": "data",
                         "verdict": call.verdict, "final_score": round(call.score, 2), "price": stock.price})
    if rows:
        await db.execute(insert(VerdictSnapshot).values(rows).on_conflict_do_nothing(constraint="uq_verdict_snapshot_day"))
        await db.commit()
    return len(rows)


async def track_record(db: AsyncSession, risk_level: str, horizon_days: int, today: date | None = None,
                       basis: Basis = "ai", tickers: set[str] | None = None) -> dict:
    """Average return `horizon_days` after each verdict, per stock, against the average of all rated stocks.
    `tickers` limits it to those stocks (e.g. the Nifty 50), the baseline included."""
    today = today or date.today()
    if basis == "data":
        risk_level = DATA_RISK_LEVEL  # the only profile recorded
    # shortcut: loads every snapshot of the basis (~500 a day for "data", ~90k rows at 6 months); move to SQL past a year
    snaps = (await db.execute(
        select(VerdictSnapshot.day, VerdictSnapshot.ticker, VerdictSnapshot.risk_level, VerdictSnapshot.verdict, VerdictSnapshot.price)
        .where(VerdictSnapshot.basis == basis, *([VerdictSnapshot.ticker.in_(tickers)] if tickers is not None else []))
        .order_by(VerdictSnapshot.day)
    )).all()
    prices: dict[str, dict[date, float]] = defaultdict(dict)
    for s in snaps:
        prices[s.ticker][s.day] = s.price

    def later_price(ticker: str, target: date) -> float | None:
        return next((prices[ticker][d] for d in sorted(prices[ticker]) if target <= d <= target + timedelta(days=PRICE_LOOKAHEAD_DAYS)), None)

    # A stock rated the same way on many days is one bet, not many: average its calls first
    calls: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
    for s in snaps:
        if s.risk_level != risk_level or s.price <= 0 or s.day + timedelta(days=horizon_days) > today:
            continue
        end = later_price(s.ticker, s.day + timedelta(days=horizon_days))
        if end is not None:
            calls[s.verdict][s.ticker].append(end / s.price - 1)

    def mean(xs: list[float]) -> float:
        return sum(xs) / len(xs)

    per_stock = {label: [mean(rs) for rs in by_ticker.values()] for label, by_ticker in calls.items()}
    by_ticker_all: dict[str, list[float]] = defaultdict(list)
    for by_ticker in calls.values():
        for ticker, returns in by_ticker.items():
            by_ticker_all[ticker].extend(returns)
    everything = [mean(rs) for rs in by_ticker_all.values()]
    baseline = mean(everything) if everything else 0.0  # unused when there are no returns
    since = min((s.day for s in snaps), default=None)
    return {
        "basis": basis,
        "risk_level": risk_level,
        "horizon_days": horizon_days,
        "tracking_since": since,
        "first_results_on": since + timedelta(days=horizon_days) if since else None,
        "all_rated_avg_return_pct": round(baseline * 100, 2) if everything else None,
        "verdicts": [
            {
                "verdict": label,
                "count": sum(len(rs) for rs in calls[label].values()),
                "stocks": len(rs),
                "avg_return_pct": round(mean(rs) * 100, 2),
                "vs_all_rated_pct": round((mean(rs) - baseline) * 100, 2),
                "share_that_rose_pct": round(sum(r > 0 for r in rs) / len(rs) * 100, 1),
            }
            for label in ("Buy", "Hold", "Avoid")
            if (rs := per_stock.get(label))
        ],
    }
