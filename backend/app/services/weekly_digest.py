"""The weekly Slack DM, Monday before the open: how each linked user's portfolio did last week, its biggest movers,
what trails its peers, and the results and dividends coming up this week."""

import asyncio
from datetime import date, datetime, timedelta

import httpx
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.logging import get_logger
from app.services.event_alerts import IST, verdict_changes
from app.services.fund_returns import fetch_history
from app.services.notify import alert_user_ids, notify_user
from app.services.nse_market import event_feeds
from app.services.price_service import yf_download

logger = get_logger(__name__)

WEEKLY_DAY = 0  # Monday
WEEKLY_HOUR_IST = 8  # before the 09:15 open, with Friday's closes and NAVs in
MOVERS = 3
LAGGARDS = 3
INDEX = "^NSEI"


def close_on_or_before(series: list[tuple[date, float]], day: date) -> float | None:
    before = [price for d, price in series if d <= day]
    return before[-1] if before else None


def fetch_closes(tickers: list[str], day: date) -> dict[str, float]:
    """Each Yahoo ticker's close on or before `day`, from one batched download."""
    frame = yf_download(tickers, period="1mo", interval="1d", auto_adjust=False, progress=False)
    out = {}
    for t in tickers:
        if ("Close", t) in frame:
            series = [(d.date(), float(v)) for d, v in frame[("Close", t)].dropna().items()]
            if (price := close_on_or_before(series, day)) is not None:
                out[t] = price
    return out


async def prices_on(stocks: list[str], funds: list[str], day: date) -> dict[str, float]:
    """Close (stocks, the NIFTY 50) or NAV (funds, by scheme code) on or before `day`; missing ones left out."""
    out = await asyncio.to_thread(fetch_closes, [*stocks, INDEX], day) if stocks else {}
    async with httpx.AsyncClient(timeout=20) as client:
        for code in funds:
            try:
                if (nav := close_on_or_before(await fetch_history(client, int(code)), day)) is not None:
                    out[code] = nav
            except (httpx.HTTPError, ValueError) as e:
                logger.warning(f"No NAV history for fund {code}: {e}")
    return out


def _money(v: float, signed: bool = False) -> str:
    """Whole rupees in Indian grouping (₹1,47,082)."""
    digits = f"{abs(v):.0f}"
    head, tail = digits[:-3], digits[-3:]
    grouped = (",".join([head[max(0, i - 2):i] for i in range(len(head), 0, -2)][::-1]) + "," if head else "") + tail
    return f"{'-' if round(v) < 0 else '+' if signed and round(v) else ''}₹{grouped}"


def weekly_text(rows: list[tuple[str, float, float]], index_pct: float | None, laggards: list[tuple[str, float]],
                lagging: int, coming: list[str], today: date, verdicts: str | None = None) -> str:
    """`rows`: (name, value now, value a week ago at today's share counts) for holdings priced both times."""
    now, then = sum(r[1] for r in rows), sum(r[2] for r in rows)
    url = f"{settings.frontend_url.rstrip('/')}/portfolios"
    lines = [f":calendar: *<{url}|Your week>, to {today - timedelta(days=3):%a %d %b}*"]
    if then:
        line = f"Portfolio {_money(now)}: {_money(now - then, True)} ({(now / then - 1) * 100:+.2f}%) on the week"
        lines.append(line + (f" · NIFTY 50 {index_pct:+.2f}%" if index_pct is not None else ""))
        moves = sorted(((name, (n / t - 1) * 100) for name, n, t in rows if t), key=lambda m: m[1])
        up = [m for m in reversed(moves) if m[1] > 0][:MOVERS]
        down = [m for m in moves if m[1] < 0][:MOVERS]
        for label, picks in (("Up most", up), ("Down most", down)):
            if picks:
                lines.append(f"{label}: " + ", ".join(f"{name} {pct:+.1f}%" for name, pct in picks))
    if laggards:
        lines.append(f"Trailing their peers ({lagging}): "
                     + ", ".join(f"{name} {behind:.0f} pts behind" for name, behind in laggards[:LAGGARDS])
                     + (" and more" if lagging > LAGGARDS else ""))
    if verdicts:
        lines.append(verdicts)
    if coming:
        lines.append("This week: " + "; ".join(coming))
    return "\n".join(lines)


async def build_weekly(db: AsyncSession, user_id: int, today: date) -> str | None:
    """One user's weekly DM, or None when they hold nothing priced."""
    from sqlalchemy import select

    from app.api.v1.portfolio import _merged, get_laggards
    from app.core.dependencies import user_dict
    from app.models.portfolio import Portfolio
    from app.models.user import User
    from app.services.dividends import upcoming_dividends
    from app.services.portfolio_balance import short_fund_name

    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        return None
    portfolios = (await db.execute(select(Portfolio).where(Portfolio.user_id == user_id))).scalars().all()
    holdings = [h for h in (await _merged(db, portfolios))[0] if h.currency == "INR" and h.shares > 0 and h.market_value]
    if not holdings:
        return None
    week_ago = today - timedelta(days=8)  # Monday: the Friday before last
    stocks = [h.ticker for h in holdings if h.kind == "stock"]
    then = await prices_on(stocks, [h.ticker for h in holdings if h.kind == "fund"], week_ago)
    rows = [(h.name if h.kind == "stock" else short_fund_name(h.name), h.market_value or 0.0, h.shares * then[h.ticker])
            for h in holdings if h.ticker in then]
    index_now = (await asyncio.to_thread(fetch_closes, [INDEX], today)).get(INDEX) if INDEX in then else None
    index_pct = (index_now / then[INDEX] - 1) * 100 if index_now else None

    review = await get_laggards(user_dict(user), db)
    end = today + timedelta(days=6)
    held = {h.ticker: h for h in holdings}
    events = await event_feeds(today)
    coming = [f"{held[e['ticker']].name} results {date.fromisoformat(e['date']):%a}"
              for e in events.get("earnings") or [] if e["ticker"] in held and e["date"] <= end.isoformat()]
    coming += [f"{held[t].name} goes ex {ex:%a} ({_money(per_share * held[t].shares)} dividend)"
               for t, ex, per_share, _ in await upcoming_dividends(set(held), today) if ex <= end]
    verdicts = await verdict_changes(db, {h.ticker for h in holdings if h.kind == "stock"}, user.risk_level, today,
                                     timedelta(days=7)) if user.risk_level else None
    return weekly_text(rows, index_pct, [(g.name, g.behind) for g in review.laggards], len(review.laggards), coming, today,
                       verdicts)


async def send_weekly_digest_if_due(now: datetime | None = None) -> bool:
    """Send this week's DM once per linked user, Monday after WEEKLY_HOUR_IST; a failed send retries next check."""
    from app.core.database import AsyncSessionLocal

    now = now or datetime.now(IST)
    if now.weekday() != WEEKLY_DAY or now.hour < WEEKLY_HOUR_IST:
        return False
    today = now.date()
    sent = 0
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        async with AsyncSessionLocal() as db:
            for uid in sorted(await alert_user_ids(db)):
                key = f"weekly:sent:{today.isoformat()}:{uid}"
                if await redis.exists(key) or not (text := await build_weekly(db, uid, today)):
                    continue
                if not await redis.set(key, "1", nx=True, ex=8 * 86400):
                    continue
                if await notify_user(db, uid, f"Quantara weekly digest, {today:%d %b %Y}", text):
                    sent += 1
                else:
                    await redis.delete(key)
    finally:
        await redis.aclose()
    if sent:
        logger.info(f"Weekly digest sent to {sent} user(s)")
    return sent > 0
