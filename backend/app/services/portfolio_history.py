"""Each portfolio's value day by day, and its return set against the market's.

The record starts when this shipped: past values can't be rebuilt honestly, since holdings and their cost were
only ever stored as they are now.
"""

from collections import defaultdict
from datetime import UTC, date, datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.market_hours import IST
from app.models.portfolio import Portfolio, PortfolioValue
from app.models.stock import Stock

BENCHMARKS = {"INR": ("^NSEI", "Nifty 50"), "USD": ("^GSPC", "S&P 500")}


def currency_of(ticker: str) -> str:
    return "INR" if ticker.upper().endswith((".NS", ".BO")) else "USD"


def values_of(portfolio: Portfolio, prices: dict[str, float | None]) -> dict[str, tuple[float, float]]:
    """{currency: (market value, cost)} of the holdings that have a price, as the holdings page counts them."""
    out: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0])
    for pos in portfolio.positions:
        price = prices.get(pos.ticker)
        if pos.shares > 0 and price is not None:
            totals = out[currency_of(pos.ticker)]
            totals[0] += pos.shares * price
            totals[1] += pos.shares * pos.cost_basis
    for pf in portfolio.funds:
        if pf.fund.nav is not None:
            out["INR"][0] += pf.units * pf.fund.nav
            out["INR"][1] += pf.units * pf.cost_basis
    return {c: (round(v, 2), round(cost, 2)) for c, (v, cost) in out.items() if v > 0}


async def snapshot_values(db: AsyncSession, now: datetime | None = None) -> int:
    """Write today's value of every portfolio; weekends are skipped (nothing trades). Returns rows written."""
    today = (now or datetime.now(UTC)).astimezone(IST)
    if today.weekday() >= 5:
        return 0
    portfolios = (await db.execute(select(Portfolio))).scalars().all()
    tickers = {p.ticker for pf in portfolios for p in pf.positions}
    prices = dict((await db.execute(select(Stock.ticker, Stock.price).where(Stock.ticker.in_(tickers)))).tuples().all())
    rows = [
        {"portfolio_id": pf.id, "day": today.date(), "currency": currency, "market_value": value, "cost_value": cost}
        for pf in portfolios
        for currency, (value, cost) in values_of(pf, prices).items()
    ]
    if rows:
        stmt = insert(PortfolioValue).values(rows)
        await db.execute(stmt.on_conflict_do_update(
            index_elements=["portfolio_id", "day", "currency"],
            set_={"market_value": stmt.excluded.market_value, "cost_value": stmt.excluded.cost_value},
        ))
        await db.commit()
    return len(rows)


def growth_index(points: list[tuple[date, float, float]]) -> list[float]:
    """100 on the first day, then compounded daily returns with money added or taken out left out.

    A day's change in cost is treated as money moved at that day's close: buying ₹10,000 more of a fund raises
    value and cost alike and is no gain. Points are (day, value, cost), oldest first.
    """
    index = [100.0] if points else []
    for (_, v0, c0), (_, v1, c1) in zip(points, points[1:], strict=False):
        day_return = (v1 - (c1 - c0)) / v0 - 1 if v0 > 0 else 0.0
        index.append(index[-1] * (1 + day_return))
    return index


def benchmark_index(days: list[date], closes: dict[date, float]) -> list[float | None]:
    """The benchmark on the same days, 100 on the first; each day takes the last close on or before it."""
    ordered = sorted(closes.items())
    out: list[float | None] = []
    base = None
    for day in days:
        close = next((c for d, c in reversed(ordered) if d <= day), None)
        if base is None and close is not None:
            base = close
        out.append(round(close / base * 100, 2) if close is not None and base else None)
    return out


async def benchmark_closes(currency: str, since: date) -> dict[date, float]:
    """Daily closes of the currency's benchmark from Yahoo, by IST date; {} when Yahoo can't be reached."""
    return await daily_closes(BENCHMARKS[currency][0], since)


async def daily_closes(symbol: str, since: date) -> dict[date, float]:
    """Daily closes of a Yahoo symbol back to about `since` (5 years at most), by IST date; {} when unreachable."""
    from app.services.yahoo_market import _cached, _spark

    span = (datetime.now(IST).date() - since).days
    range_ = "3mo" if span < 80 else "1y" if span < 360 else "5y"

    async def build() -> dict[date, float]:
        entry = (await _spark([symbol], range_=range_)).get(symbol) or {}
        return {
            datetime.fromtimestamp(t, IST).date(): c
            for t, c in zip(entry.get("timestamp") or [], entry.get("close") or [], strict=False) if c is not None
        }

    closes: dict[date, float] | None = await _cached(f"benchmark:{symbol}:{range_}", 3600, build)
    return closes or {}


async def value_history(db: AsyncSession, portfolio_ids: list[int]) -> list[dict]:
    """Per currency: each day's value, invested amount, growth index and benchmark index, summed over portfolios."""
    rows = (await db.execute(
        select(PortfolioValue).where(PortfolioValue.portfolio_id.in_(portfolio_ids)).order_by(PortfolioValue.day)
    )).scalars().all()
    by_currency: dict[str, dict[date, list[float]]] = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0]))
    for r in rows:
        totals = by_currency[r.currency][r.day]
        totals[0] += r.market_value
        totals[1] += r.cost_value
    out = []
    for currency in sorted(by_currency):
        points = [(d, v, c) for d, (v, c) in sorted(by_currency[currency].items())]
        growth = growth_index(points)
        days = [d for d, _, _ in points]
        bench = benchmark_index(days, await benchmark_closes(currency, days[0])) if currency in BENCHMARKS else [None] * len(days)
        out.append({
            "currency": currency,
            "benchmark": BENCHMARKS.get(currency, (None, None))[1],
            "points": [
                {"day": d, "value": round(v, 2), "invested": round(c, 2), "growth": round(g, 2), "benchmark": b}
                for (d, v, c), g, b in zip(points, growth, bench, strict=True)
            ],
        })
    return out
