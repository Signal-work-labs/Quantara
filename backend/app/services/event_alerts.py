"""The one daily Slack message: market highlights at the close, plus news on watched or held stocks.

Signals and transcripts show in the app's bell and land here once a day, instead of as a stream of separate pings.
Price alerts are the exception: the user set a level and wants to know when it's crossed, so they are also DMed
as they fire (price_service).
"""

import asyncio
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from sqlalchemy import select, union, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import sleep_wall, utcnow
from app.core.config import settings
from app.core.logging import get_logger
from app.models.portfolio import PortfolioPosition
from app.models.price_alert import PriceAlert
from app.models.signal import Signal
from app.models.stock import Stock
from app.models.watchlist import WatchlistItem
from app.services.notify import (
    alert_user_ids,
    email_configured,
    notify_slack,
    notify_user,
    slack_configured,
)
from app.services.nse_market import event_feeds
from app.services.screen_alerts import screen_section

logger = get_logger(__name__)

IST = ZoneInfo("Asia/Kolkata")
DIGEST_HOUR_IST = 16  # NSE closes 15:30; by 16:00 the 15-minute price job has the closing prices
DIGEST_CHECK_SECONDS = 10 * 60
MOVERS_IN_DIGEST = 3
SIGNAL_MAX_AGE = timedelta(days=7)  # a signal saved today about an older event still counts; backfill doesn't


def digest(events: dict, tickers: set[str], day: date) -> str | None:
    """Lines for `day`'s results meetings and ex-dates on `tickers`, or None when there are none."""
    when = day.isoformat()
    lines = [
        f"• {e['ticker']}: results board meeting" for e in events.get("earnings") or []
        if e["date"] == when and e["ticker"] in tickers
    ] + [
        f"• {a['ticker']}: ex-date for {a['subject']}" for a in events.get("corporate_actions") or []
        if a["ex_date"] == when and a["ticker"] in tickers
    ]
    return "\n".join(lines) if lines else None


def _pct(price: float | None, prev: float | None) -> float | None:
    return (price / prev - 1) * 100 if price and prev else None


def _link(stock: Stock) -> str:
    """Slack link to the stock's research page."""
    url = f"{settings.frontend_url.rstrip('/')}/research/{stock.ticker}"
    return f"<{url}|{stock.name or stock.ticker}>"


def _price(stock: Stock) -> str:
    symbol = "₹" if stock.ticker.endswith((".NS", ".BO")) else "$"
    pct = _pct(stock.price, stock.previous_close)
    return f"{symbol}{stock.price:,.2f}" + (f" ({pct:+.1f}%)" if pct is not None else "") if stock.price else "no price"


async def build_daily_digest(
    db: AsyncSession, indices: dict[str, tuple[float, float]], events: dict, today: date
) -> str:
    """The digest text. `indices` maps a name to (level, day change); `events` is nse_market.event_feeds()."""
    from app.api.v1.market import _indian_stocks, summarize_stocks

    since = utcnow() - timedelta(hours=24)
    lines = [f":bar_chart: *Market close, {today:%a %d %b}*"]
    if indices:
        lines.append(" · ".join(
            f"{name} {level:,.0f} ({change / (level - change) * 100:+.2f}%)" if level != change else f"{name} {level:,.0f}"
            for name, (level, change) in indices.items()
        ))
    gainers, losers, _, _ = summarize_stocks(await _indian_stocks(db))
    for label, movers in (("Top gainers", gainers), ("Top losers", losers)):
        if movers:
            lines.append(f"{label}: " + ", ".join(f"{m.name or m.ticker} {m.change_pct:+.1f}%" for m in movers[:MOVERS_IN_DIGEST]))

    tickers = set((await db.execute(
        union(select(WatchlistItem.ticker), select(PortfolioPosition.ticker))
    )).scalars().all())
    if tickers:
        stocks = (await db.execute(select(Stock).where(Stock.ticker.in_(tickers)).order_by(Stock.ticker))).scalars().all()
        news: dict[str, list[str]] = {s.ticker: [] for s in stocks}
        alerts = (await db.execute(select(PriceAlert).where(
            PriceAlert.ticker.in_(tickers), PriceAlert.triggered_at >= since
        ))).scalars().all()
        for a in alerts:
            news.setdefault(a.ticker, []).append(f"price alert hit ({a.direction} {a.target_price:g})")
        signals = (await db.execute(select(Signal).where(
            Signal.ticker.in_(tickers), Signal.created_at >= since, Signal.timestamp >= utcnow() - SIGNAL_MAX_AGE
        ))).scalars().all()
        for sig in signals:
            news.setdefault(sig.ticker, []).append(sig.signal_type.replace("_", " "))
        for s in stocks:
            if s.filing_updated_at and s.filing_updated_at >= since:
                news[s.ticker].append("earnings-call transcript in, AI summary ready")
        lines.append("\n*Your stocks*")
        for s in stocks:
            extra = "; ".join(dict.fromkeys(news[s.ticker]))  # dedupe, keep order
            lines.append(f"• {_link(s)} {_price(s)}" + (f": {extra}" if extra else ""))

        tomorrow = today + timedelta(days=1)
        upcoming = digest(events, tickers, tomorrow)
        if upcoming:
            lines.append(f"\n*Tomorrow ({tomorrow:%a %d %b})*\n{upcoming}")
    return "\n".join(lines)


async def _market_indices() -> dict[str, tuple[float, float]]:
    from app.api.v1.market import _FALLBACK_QUOTES, _get_quotes

    quotes = await _get_quotes()
    # Leave out an index Yahoo didn't answer for, rather than print a stale fallback level
    return {
        name: quotes[sym] for sym, name in (("^NSEI", "NIFTY 50"), ("^BSESN", "SENSEX"))
        if quotes.get(sym) and quotes[sym] != _FALLBACK_QUOTES[sym]
    }


async def portfolio_section(db: AsyncSession, user_id: int, today: date) -> str | None:
    """One user's part of the digest: their mix against target, holdings rated Avoid, and verdicts that changed."""
    from app.api.v1.portfolio import get_all_balance
    from app.core.dependencies import user_dict
    from app.models.portfolio import Portfolio
    from app.models.user import User
    from app.services.portfolio_balance import CLASSES

    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        return None
    lines: list[str] = []
    portfolios = (await db.execute(select(Portfolio).where(Portfolio.user_id == user_id))).scalars().all()
    if portfolios:
        balance = await get_all_balance(user_dict(user), db, 0)
        mix, t = balance.mix.get("INR"), balance.target
        if mix:
            shares = " · ".join(f"{round(mix[c])}% {c}" for c in CLASSES if mix.get(c))
            off = any(f.kind == "mix" for f in balance.flags)
            lines.append(f"Mix: {shares} (target {t.equity:g}/{t.debt:g}/{t.cash:g}/{t.gold:g} equity/debt/cash/gold)"
                         + (": off target, the rebalancing plan says what to move" if off else ": on target"))
        avoid = [f.ticker for f in balance.flags if f.kind == "verdict" and f.ticker]
        if avoid:
            lines.append(f"Rated Avoid for you ({len(avoid)}): " + ", ".join(await _names(db, avoid)))

    held = {p.ticker for pf in portfolios for p in pf.positions if p.shares > 0}
    held |= set((await db.execute(select(WatchlistItem.ticker).where(WatchlistItem.user_id == user_id))).scalars())
    lines += await new_results(db, held, today)
    if user.risk_level and (line := await verdict_changes(db, held, user.risk_level, today, timedelta(days=1))):
        lines.append(line)
    lines += await maturities(db, user_id, today)
    if not lines:
        return None
    url = f"{settings.frontend_url.rstrip('/')}/portfolios"
    return f"*<{url}|Your portfolios>*\n" + "\n".join(f"• {line}" for line in lines)


def _digest_time(day: date) -> datetime:
    """`day`'s digest hour as naive UTC, the way filing times are stored."""
    return datetime.combine(day, time(DIGEST_HOUR_IST), IST).astimezone(UTC).replace(tzinfo=None)


async def new_results(db: AsyncSession, tickers: set[str], today: date) -> list[str]:
    """"Example Labs: results for the quarter to 30 Sep 2026: profit ₹12 Cr, up 9% on a year ago" for each held or
    watched stock that filed since the last weekday's digest.
    shortcut: by filing time, so a result the results job stores after the digest that covered its filing is never
    sent; keep a sent-marker per result if that shows up."""
    from app.models.quarterly_result import QuarterlyResult
    from app.services.holding_updates import results_text

    if not tickers:
        return []
    last = today - timedelta(days=1)
    while last.weekday() >= 5:
        last -= timedelta(days=1)
    rows = (await db.execute(select(QuarterlyResult).where(
        QuarterlyResult.ticker.in_(tickers),
        QuarterlyResult.filed_at >= _digest_time(last), QuarterlyResult.filed_at < _digest_time(today),
    ).order_by(QuarterlyResult.ticker))).scalars().all()
    names = await _names(db, [r.ticker for r in rows])
    out = []
    for r, name in zip(rows, names, strict=True):
        year_ago = await db.get(QuarterlyResult, (r.ticker, r.quarter_end.replace(year=r.quarter_end.year - 1)))
        text, _ = results_text(r, year_ago)
        out.append(f"{name}: {text[0].lower()}{text[1:]}")
    return out


MATURITY_NOTICE_DAYS = 7


async def maturities(db: AsyncSession, user_id: int, today: date) -> list[str]:
    """A line for each saving entered by hand that matures within a week, every day until it does."""
    from app.models.other_asset import OtherAsset

    due = (await db.execute(select(OtherAsset).where(
        OtherAsset.user_id == user_id, OtherAsset.matures_on >= today,
        OtherAsset.matures_on <= today + timedelta(days=MATURITY_NOTICE_DAYS)).order_by(OtherAsset.matures_on))).scalars()
    return [f"{a.name} matures {'today' if a.matures_on == today else f'on {a.matures_on:%a %d %b}'}: "
            "plan where the money goes next" for a in due if a.matures_on]


async def verdict_changes(db: AsyncSession, tickers: set[str], risk_level: str, today: date, back: timedelta) -> str | None:
    """"Verdicts changed since Mon 07 Dec: Example Labs Hold → Buy (mostly the research outlook 60 → 72)", comparing
    the latest record with the last one at least `back` older; None when nothing changed or there is no record that far back."""
    from app.models.verdict_snapshot import VerdictSnapshot
    from app.services.holding_updates import moved_most

    if not tickers:
        return None
    days = (await db.execute(
        select(VerdictSnapshot.day).where(VerdictSnapshot.day <= today).distinct().order_by(VerdictSnapshot.day.desc())
    )).scalars().all()
    if not days:
        return None
    latest = days[0]
    earlier = next((d for d in days if d <= latest - back), None)
    if earlier is None:
        return None
    rows = (await db.execute(select(VerdictSnapshot).where(
        VerdictSnapshot.day.in_((latest, earlier)), VerdictSnapshot.ticker.in_(tickers), VerdictSnapshot.risk_level == risk_level,
    ))).scalars().all()
    now = {r.ticker: r for r in rows if r.day == latest}
    before = {r.ticker: r for r in rows if r.day == earlier}
    changed = sorted(t for t in now if t in before and now[t].verdict != before[t].verdict)
    if not changed:
        return None
    names = dict(zip(changed, await _names(db, changed), strict=True))

    def change(t: str) -> str:
        why = moved_most(before[t], now[t]).removeprefix(", ")
        return f"{names[t]} {before[t].verdict} → {now[t].verdict}" + (f" ({why})" if why else "")
    return f"Verdicts changed since {earlier:%a %d %b}: " + "; ".join(change(t) for t in changed)


async def _names(db: AsyncSession, tickers: list[str]) -> list[str]:
    found = dict((await db.execute(select(Stock.ticker, Stock.name).where(Stock.ticker.in_(tickers)))).tuples().all())
    return [found.get(t) or t for t in tickers]


async def send_daily_digest_if_due(now: datetime | None = None) -> bool:
    """Send today's digest once per recipient, on a weekday after DIGEST_HOUR_IST; returns whether any was sent.

    With the bot, each linked user gets a DM with their own portfolio section; with only a webhook, the shared
    part goes to its channel. A recipient whose send fails is tried again at the next check.
    shortcut: NSE holidays still get a digest (of the last session); check the holiday list if that annoys.
    """
    from app.core.database import AsyncSessionLocal

    now = now or datetime.now(IST)
    if now.weekday() >= 5 or now.hour < DIGEST_HOUR_IST or not (slack_configured() or email_configured()):
        return False
    today = now.date()
    sent = 0
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        async with AsyncSessionLocal() as db:
            recipients: list[int | None] = [*sorted(await alert_user_ids(db))] or [None]
            keys = {uid: f"digest:sent:{today.isoformat()}" + (f":{uid}" if uid is not None else "") for uid in recipients}
            due = [uid for uid in recipients if not await redis.exists(keys[uid])]
            if not due:
                return False
            indices, events = await asyncio.gather(_market_indices(), event_feeds(today))
            shared = await build_daily_digest(db, indices, events, today)
            for uid in due:
                mine = "\n\n".join(filter(None, [await portfolio_section(db, uid, today),
                                                   await screen_section(db, redis, uid, today)])) if uid is not None else None
                text = f"{shared}\n\n{mine}" if mine else shared
                # Claimed only once built, so a failed build retries next check; NX keeps it to one send across workers
                if not await redis.set(keys[uid], "1", nx=True, ex=3 * 86400):
                    continue
                subject = f"Quantara daily digest, {today:%d %b %Y}"
                if await (notify_user(db, uid, subject, text) if uid is not None else notify_slack(text)):
                    sent += 1
                else:
                    await redis.delete(keys[uid])  # so the next check tries again
    finally:
        await redis.aclose()
    if sent:
        logger.info(f"Daily digest sent to {sent} recipient(s)")
    return sent > 0


async def send_due_reminders(db: AsyncSession, now: datetime) -> int:
    """Event reminders fall due the afternoon before (at the digest hour, IST), or at once if set later than that.

    Each is claimed once (UPDATE ... WHERE sent_at IS NULL), so two workers never send it twice; it then shows in
    the bell. shortcut: a Slack/email send that fails isn't retried; the bell still has it.
    """
    from app.models.event_reminder import EventReminder, reminder_link

    cutoff = now.date() + timedelta(days=1) if now.hour >= DIGEST_HOUR_IST else now.date()
    due = (await db.execute(
        update(EventReminder).where(EventReminder.sent_at.is_(None), EventReminder.event_date <= cutoff)
        .values(sent_at=utcnow()).returning(EventReminder)
    )).scalars().all()
    await db.commit()
    for r in due:
        when = "today" if r.event_date <= now.date() else f"tomorrow, {r.event_date:%a %d %b}"
        url = settings.frontend_url.rstrip("/") + reminder_link(r.kind, r.ticker)
        await notify_user(db, r.user_id, f"Reminder: {r.label}", f":bell: *Reminder:* {r.label}, {when}. <{url}|Open in Quantara>")
    return len(due)


async def _send_due_reminders() -> None:
    from app.core.database import AsyncSessionLocal

    async with AsyncSessionLocal() as db:
        await send_due_reminders(db, datetime.now(IST))


async def run_periodic_daily_digest(interval_seconds: int = DIGEST_CHECK_SECONDS) -> None:
    """Background loop: checks every few minutes whether today's digest, or Monday's weekly one, is due."""
    import sentry_sdk

    from app.services.weekly_digest import send_weekly_digest_if_due

    while True:
        for send in (send_daily_digest_if_due, send_weekly_digest_if_due, _send_due_reminders):  # one failing doesn't hold up the others
            try:
                await send()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.error(f"Error in {send.__name__}: {e}", exc_info=True)
                sentry_sdk.capture_exception(e)
        await sleep_wall(interval_seconds)
