"""The shared demo account: a made-up investor with sample holdings, for anyone trying Quantara from /welcome/.

Run on the server to create or reset it (needs DEMO_EMAIL set):
    python -m app.services.demo
It is read-only for visitors (core/dependencies.py), so a reset is only needed when the sample data should change.
Every figure here is invented; the stocks and funds are simply large, well-known names.
"""

import asyncio
import secrets
from datetime import date, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import get_password_hash
from app.models.mutual_fund import MutualFund
from app.models.other_asset import OtherAsset
from app.models.portfolio import Portfolio, PortfolioFund, PortfolioPosition
from app.models.price_alert import PriceAlert
from app.models.user import User
from app.models.watchlist import WatchlistItem

# (ticker, shares, average cost as a share of today's price): costs follow the market, so splits and bonuses
# never turn the sample into big made-up losses; a mix of gains and one small loss reads like a real portfolio
STOCKS = [
    ("RELIANCE.NS", 40, 0.82), ("HDFCBANK.NS", 60, 0.88), ("TCS.NS", 15, 1.06), ("INFY.NS", 35, 0.93),
    ("ITC.NS", 150, 0.85), ("LT.NS", 12, 0.78), ("BHARTIARTL.NS", 30, 0.7), ("SUNPHARMA.NS", 20, 0.9),
]
WATCHLIST = ["MARUTI.NS", "ASIANPAINT.NS", "BAJFINANCE.NS", "TITAN.NS"]
# (a name pattern for a direct-growth fund, units, average cost as a share of today's NAV)
FUNDS = [("%nifty 50 index%direct%growth%", 900, 0.84), ("%flexi cap%direct%growth%", 1200, 0.8), ("%liquid%direct%growth%", 15, 0.95)]


async def _prices(db: AsyncSession, tickers: list[str]) -> dict[str, float]:
    """Today's stored price of each ticker this database tracks with one."""
    from app.models.stock import Stock

    rows = await db.execute(select(Stock.ticker, Stock.price).where(Stock.ticker.in_(tickers), Stock.price > 0))
    return {t: float(p) for t, p in rows}


async def seed_demo(db: AsyncSession, email: str) -> User:
    """Create the demo user, or reset it to the sample data. Skips stocks or funds this database doesn't track."""
    user = (await db.execute(select(User).where(func.lower(User.email) == email.lower()))).scalar_one_or_none()
    if user is None:
        user = User(email=email, hashed_password=get_password_hash(secrets.token_urlsafe(32)), is_active=True)
        db.add(user)
        await db.flush()
    else:
        for portfolio in (await db.execute(select(Portfolio).where(Portfolio.user_id == user.id))).scalars():
            await db.delete(portfolio)  # the ORM cascade takes its positions, funds, trades and values
        for model in (WatchlistItem, OtherAsset, PriceAlert):
            await db.execute(delete(model).where(model.user_id == user.id))
        await db.flush()
    today = date.today()
    user.is_active = True
    user.hashed_password = get_password_hash(secrets.token_urlsafe(32))  # nobody can sign in with a password
    user.totp_enabled = False
    user.plan = "premium"  # visitors try Kosh too
    user.risk_level, user.volatility_tolerance, user.investment_horizon = "Moderate", 0.5, 15
    user.retirement_goal = {"age": 34, "retire_age": 58, "life_age": 85, "expense": 60000, "inflation": 6,
                            "pre_return": 11, "post_return": 7, "monthly_now": 25000, "saved_on": today.isoformat()}

    prices = await _prices(db, [t for t, _, _ in STOCKS] + WATCHLIST)
    known = set(prices)
    stocks = [(t, n, round(prices[t] * f, 2)) for t, n, f in STOCKS if t in known]
    total = sum(n * c for _, n, c in stocks) or 1
    core = Portfolio(user_id=user.id, name="Long-term core", description="Sample portfolio of large Indian companies",
                     initial_investment=total)
    core.positions = [PortfolioPosition(ticker=t, shares=n, cost_basis=c, weight=n * c / total) for t, n, c in stocks]
    funds = Portfolio(user_id=user.id, name="Mutual funds", description="Sample SIP funds", initial_investment=100000)
    for pattern, units, factor in FUNDS:
        fund = (await db.execute(select(MutualFund).where(MutualFund.name.ilike(pattern))
                                 .order_by(MutualFund.scheme_code).limit(1))).scalar_one_or_none()
        if fund:
            funds.funds.append(PortfolioFund(scheme_code=fund.scheme_code, units=units, cost_basis=round(fund.nav * factor, 4)))
    db.add_all([core, funds])
    db.add_all([WatchlistItem(user_id=user.id, ticker=t) for t in WATCHLIST if t in known])
    db.add_all([
        OtherAsset(user_id=user.id, kind="fd", name="Bank FD", amount=200000, as_of=today, rate_pct=7.1,
                   matures_on=today + timedelta(days=240)),
        OtherAsset(user_id=user.id, kind="gold", name="Gold coins", amount=80000, as_of=today),
    ])
    await db.commit()
    print(f"demo ready: {len(stocks)} stocks, {len(funds.funds)} funds, {len([t for t in WATCHLIST if t in known])} watched")
    return user


async def _main() -> None:
    from app.core.database import AsyncSessionLocal

    if not settings.demo_email:
        raise SystemExit("Set DEMO_EMAIL first; it names the demo account")
    async with AsyncSessionLocal() as db:
        await seed_demo(db, settings.demo_email)


if __name__ == "__main__":
    asyncio.run(_main())
