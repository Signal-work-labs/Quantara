"""Filings, earnings calls and events from NSE's and BSE's public RSS feeds.

NSE's website API refuses cloud servers, but both exchanges publish RSS feeds meant for exactly this kind of
reading: NSE on its archive host, BSE on its own site. Each feed holds only the latest items (BSE about 230
announcements, NSE a handful per feed), so they're polled every couple of minutes and kept in exchange_filings.
The pages then read history from there. Next results dates come from Yahoo for tracked stocks, filling the gap
until a board meeting is announced.
"""

import asyncio
import html
import re
from datetime import date, datetime, timedelta
from typing import Any

import httpx
import sentry_sdk
from sqlalchemy import delete, literal, or_, select, union_all
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import sleep_wall, utcnow
from app.core.config import settings
from app.core.logging import get_logger
from app.core.market_hours import IST
from app.models.exchange_filing import ExchangeFiling
from app.models.listed_security import ListedSecurity
from app.models.portfolio import Portfolio, PortfolioPosition
from app.models.stock import Stock
from app.models.watchlist import WatchlistItem
from app.services.notify import alert_user_ids, notify_user

logger = get_logger(__name__)

FEEDS = (
    ("bse", "announcements", "https://www.bseindia.com/data/xml/announcements.xml"),
    ("nse", "announcements", "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml"),
    ("nse", "results", "https://nsearchives.nseindia.com/content/RSS/Financial_Results.xml"),
    ("nse", "board_meetings", "https://nsearchives.nseindia.com/content/RSS/Board_Meetings.xml"),
    ("nse", "corporate_actions", "https://nsearchives.nseindia.com/content/RSS/Corporate_action.xml"),
)
POLL_SECONDS = 120  # NSE's feeds say ttl 5 minutes; BSE's moves faster in market hours
KEEP_DAYS = 120
FEEDS_LOCK_ID = 7_301_011
RESULTS_DATES_LOCK_ID = 7_301_012
RESULTS_DATES_EVERY = 30 * 60
RESULTS_DATES_BATCH = 250  # stocks checked per run; the ~2,700 tracked ones cycle in under a day
_HEADERS = {"User-Agent": "Quantara/1.0 (personal research app)"}

_ITEM = re.compile(r"<item>(.*?)</item>", re.S)
_DATE = re.compile(r"\b(\d{1,2}-[A-Za-z]{3}-\d{4})\b")
_FIELD = re.compile(r"([A-Z][A-Z /]+):\s*([^|]*)")
CALL_WORDS = re.compile(r"transcript|con\.?\s?call|conference call|earnings call|analyst|investors?\s+meet|audio|video recording", re.I)
NOISE = re.compile(r"^NAV as (of|on)\b", re.I)  # ETF and fund NAV notices crowd out company filings
# Mutual funds and ETFs file NAVs, dividends (IDCW) and scheme notices by the hundred; the pages are about companies
FUND = re.compile(r"\b(fund|funds|etf|mutual|idcw|fmp|fixed maturity|interval scheme)\b", re.I)


def _tag(name: str, text: str) -> str | None:
    match = re.search(rf"<{name}\b[^>]*>(.*?)</{name}>", text, re.S)
    if not match:
        return None
    value = match.group(1).strip()
    value = re.sub(r"^<!\[CDATA\[(.*)\]\]>$", r"\1", value, flags=re.S)
    return html.unescape(value).strip() or None


def _when(text: str | None) -> datetime | None:
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y"):
        try:
            return datetime.strptime((text or "").strip(), fmt)
        except ValueError:
            continue
    return None


def parse_feed(source: str, feed: str, xml: str) -> list[dict]:
    """Items of one feed as rows for exchange_filings; unparseable items are skipped."""
    rows = []
    for item in _ITEM.findall(xml):
        title, link = _tag("title", item) or "", _tag("link", item)
        published = _when(_tag("pubDate", item))
        if not title or not link or not published:
            continue
        description = _tag("description", item)
        scrip = _tag("scripcode", item)
        company = title
        if source == "bse":  # "Pine Labs Ltd (544606)"
            m = re.match(r"(.*?)\s*\((\d{5,6})\)\s*$", title)
            if m:
                company, scrip = m.group(1), scrip or m.group(2)
        subject = description
        if feed in ("corporate_actions", "board_meetings"):
            company = re.split(r"\s+-\s+[A-Za-z -]*Date\s*:", title)[0]  # "Kapston Services Limited - Ex-Date: 10-Dec-2026"
            subject = f"{title} | {description or ''}"  # the title carries the date
        if NOISE.search(subject or "") or (source == "bse" and FUND.search(company)):
            continue
        rows.append({"source": source, "feed": feed, "link": link[:600], "company": company.strip()[:255],
                     "scrip": scrip, "subject": subject, "published_at": published})
    return rows


def normalize_name(name: str) -> str:
    """Company names as NSE and BSE both write them: "Pine Labs Limited" and "Pine Labs Ltd" match."""
    n = name.lower().replace("&", " and ")
    n = re.sub(r"\blimited\b", "ltd", n)
    n = re.sub(r"[^a-z0-9 ]", " ", n)
    n = re.sub(r"\b(the|ltd|co|company|corporation|corp)\b", " ", n)
    return re.sub(r"\s+", " ", n).strip()


async def ticker_names(db: AsyncSession) -> dict[str, str]:
    """Normalized company name -> NSE ticker, dropping names two listings share."""
    seen: dict[str, str | None] = {}
    for ticker, name in (await db.execute(
        select(ListedSecurity.ticker, ListedSecurity.name).where(ListedSecurity.exchange == "NSE", ListedSecurity.is_etf.is_(False))
    )).all():
        key = normalize_name(name)
        seen[key] = ticker if key not in seen else None
    return {k: v for k, v in seen.items() if v}


async def poll_feeds(db: AsyncSession, client: httpx.AsyncClient) -> int:
    """Fetch every feed once and keep what's new; returns how many items were added."""
    names = await ticker_names(db)
    added, fresh = 0, []
    for source, feed, url in FEEDS:
        try:
            resp = await client.get(url)
            resp.raise_for_status()
        except httpx.HTTPError as e:
            logger.warning(f"Exchange feed unavailable ({source} {feed}): {e}")
            continue
        rows = parse_feed(source, feed, resp.text)
        for r in rows:
            r["ticker"] = names.get(normalize_name(r["company"]))
        if rows:
            result = await db.execute(
                pg_insert(ExchangeFiling).values(rows).on_conflict_do_nothing(constraint="uq_exchange_filing")
                .returning(ExchangeFiling)
            )
            new = list(result.scalars())
            added += len(new)
            fresh += [f for f in new if f.source == "bse"]
    await db.execute(delete(ExchangeFiling).where(ExchangeFiling.published_at < utcnow() - timedelta(days=KEEP_DAYS)))
    await db.commit()
    if fresh:
        await alert_new_filings(db, fresh)
    return added


SENTIMENT_ICON = {"Positive": "🟢", "Neutral": "⚪", "Negative": "🔴"}


def _filed(published_at: datetime, now_ist: datetime) -> str:
    minutes = int((now_ist - published_at).total_seconds() // 60)
    if minutes < 3:
        return "Filed just now"
    return f"Filed {minutes} min ago" if minutes < 60 else f"Filed {published_at:%d %b, %H:%M}"


def filing_alert(filings: list[tuple[ExchangeFiling, str]], now_ist: datetime | None = None) -> str:
    """One Slack message: each filing as a card with its AI headline, key point, sentiment and summary.

    `filings` pairs each filing with why the user sees it ("On your watchlist", "In your portfolio"). A filing
    without a summary (PDF unreadable, model down) shows its exchange subject instead.
    """
    base = settings.frontend_url.rstrip("/")
    now_ist = now_ist or datetime.now(IST).replace(tzinfo=None)
    cards = []
    for f, why in filings:
        kind = f.ai_category or category(f.subject)
        lines = [f"*Exchange filing · {f.company} · {kind}*", f"{_filed(f.published_at, now_ist)} · {why}"]
        if f.ai_headline:
            lines.append(f"*{f.ai_headline}*")
            if f.ai_hook:
                lines.append(f"📌 {f.ai_hook}")
            if f.ai_sentiment:
                lines.append(f"Sentiment: {SENTIMENT_ICON[f.ai_sentiment]} {f.ai_sentiment}")
            if f.ai_summary:
                lines.append(f.ai_summary)
        else:
            subject = (f.subject or "").strip()
            lines.append(subject[:280] + "…" if len(subject) > 280 else subject)
        lines.append(f"<{base}/research/{_ticker(f)}|Open in Quantara> · <{f.link}|Filing>")
        cards.append("\n".join(lines))
    return "\n\n".join(cards)


async def summarize(db: AsyncSession, filings: list[ExchangeFiling]) -> None:
    """Fill the AI fields of `filings` (a few model calls at a time) and save them."""
    from app.services.filing_summary import summarize_filing

    sem = asyncio.Semaphore(3)

    async def one(f: ExchangeFiling) -> None:
        async with sem:
            fields = await summarize_filing(f.link, f.subject)
        for key, value in (fields or {}).items():
            setattr(f, key, value)

    await asyncio.gather(*(one(f) for f in filings if not f.ai_headline))
    await db.commit()


async def owners_of(db: AsyncSession, tickers: set[str]) -> list[tuple[int, str, str]]:
    """(user id, ticker, why they see it) for everyone holding or watching any of `tickers`."""
    rows = (await db.execute(union_all(
        select(Portfolio.user_id, PortfolioPosition.ticker, literal("In your portfolio"))
        .join(PortfolioPosition, PortfolioPosition.portfolio_id == Portfolio.id).where(PortfolioPosition.ticker.in_(tickers)),
        select(WatchlistItem.user_id, WatchlistItem.ticker, literal("On your watchlist")).where(WatchlistItem.ticker.in_(tickers)),
    ))).all()
    return [(user_id, ticker, why) for user_id, ticker, why in rows]


async def alert_recipients(db: AsyncSession, owners: list[tuple[int, str, str]]) -> dict[int, dict[str, str]]:
    """Users alerts can reach (Slack or email) -> {ticker: why}; held beats watched when a user has both."""
    users = await alert_user_ids(db)
    per_user: dict[int, dict[str, str]] = {}
    for user_id, ticker, why in owners:
        if user_id in users and per_user.setdefault(user_id, {}).get(ticker) != "In your portfolio":
            per_user[user_id][ticker] = why
    return per_user


async def alert_new_filings(db: AsyncSession, new: list[ExchangeFiling]) -> int:
    """Summarise new filings on held or watched stocks, then DM each Slack-linked owner; returns messages sent.

    Only BSE's feed is used here: it carries every announcement (NSE's holds a handful at a time) and nearly every
    NSE company is also listed on BSE, so one source means no double pings or double summaries. An item published
    days ago that only now turned up in the feed isn't news, so it's skipped.
    """
    recent = utcnow() - timedelta(days=1)  # published_at is IST; a few hours either way doesn't matter here
    by_ticker: dict[str, list[ExchangeFiling]] = {}
    for f in new:
        if f.published_at >= recent and _ticker(f):
            by_ticker.setdefault(_ticker(f), []).append(f)
    if not by_ticker:
        return 0
    owners = await owners_of(db, set(by_ticker))
    if not owners:
        return 0
    await summarize(db, [f for t in sorted({t for _, t, _ in owners}) for f in by_ticker[t]])

    sent = 0
    for user_id, tickers in (await alert_recipients(db, owners)).items():
        items = [(f, tickers[t]) for t in sorted(tickers) for f in by_ticker[t]]
        sent += await notify_user(db, user_id, "New filings on your stocks", filing_alert(items))
    return sent


# ---------- Reading: shaped like the NSE-API versions the pages already understand

CATEGORIES = (
    ("Financial Results", re.compile(r"financial result|quarterly result|audited|unaudited", re.I)),
    ("Analysts/Institutional Investor Meet/Con. Call Updates", CALL_WORDS),
    ("Board Meeting", re.compile(r"board meeting|outcome of board", re.I)),
    ("Dividend", re.compile(r"dividend|record date|book closure", re.I)),
    ("Insider Trading / SAST", re.compile(r"insider|regulation 7|reg\.? 29|sast|acquisition of shares|pledge", re.I)),
    ("Credit Rating", re.compile(r"credit rating", re.I)),
    ("Press Release", re.compile(r"press release|media release", re.I)),
    ("Shareholders Meeting", re.compile(r"agm|egm|postal ballot|general meeting|voting results", re.I)),
)


def category(subject: str | None) -> str:
    return next((name for name, pattern in CATEGORIES if pattern.search(subject or "")), "General Updates")


def _ticker(f: ExchangeFiling) -> str:
    return f.ticker or (f"{f.scrip}.BO" if f.scrip else "")


async def _recent(db: AsyncSession, feeds: tuple[str, ...], since: datetime) -> list[ExchangeFiling]:
    return list((await db.execute(
        select(ExchangeFiling).where(ExchangeFiling.feed.in_(feeds), ExchangeFiling.published_at >= since)
        .order_by(ExchangeFiling.published_at.desc())
    )).scalars())


def _dedupe(items: list[ExchangeFiling]) -> list[ExchangeFiling]:
    """The same announcement often comes through both exchanges; keep the first (newest) per company and subject,
    unless a later copy carries the AI summary."""
    kept: dict[tuple, int] = {}
    out: list[ExchangeFiling] = []
    for f in items:
        key = (f.ticker or normalize_name(f.company), (f.subject or "").lower()[:80], f.published_at.date())
        if key not in kept:
            kept[key] = len(out)
            out.append(f)
        elif f.ai_headline and not out[kept[key]].ai_headline:
            out[kept[key]] = f
    return out


async def filings(db: AsyncSession, days: int, today: date) -> list[dict]:
    since = datetime.combine(today - timedelta(days=days - 1), datetime.min.time())
    items = _dedupe(await _recent(db, ("announcements", "results"), since))
    return [filing_row(f) for f in items]


def filing_row(f: ExchangeFiling) -> dict:
    """One kept filing as the Filings page shows it."""
    return {
        "id": f.id, "ticker": _ticker(f), "company": f.company, "category": f.ai_category or category(f.subject), "summary": f.subject,
        "filed_at": f.published_at.isoformat(sep=" "), "pdf_url": f.link if f.link.lower().endswith(".pdf") else None,
        "headline": f.ai_headline, "hook": f.ai_hook, "sentiment": f.ai_sentiment, "ai_summary": f.ai_summary,
    }


async def concalls(db: AsyncSession, days: int, today: date) -> list[dict]:
    from app.services.concalls import call_kind

    since = datetime.combine(today - timedelta(days=days - 1), datetime.min.time())
    out = []
    for f in _dedupe(await _recent(db, ("announcements",), since)):
        if not CALL_WORDS.search(f.subject or ""):
            continue
        kind = call_kind(f.subject or "") or "schedule"
        out.append({"ticker": _ticker(f), "company": f.company, "kind": kind, "summary": f.subject,
                    "filed_at": f.published_at.isoformat(sep=" "),
                    "pdf_url": f.link if f.link.lower().endswith(".pdf") else None})
    return out


def _fields(subject: str) -> dict[str, str]:
    """"SERIES:EQ |PURPOSE:INTERIM DIVIDEND |RECORD DATE:09-Dec-2026" -> {"PURPOSE": ..., "RECORD DATE": ...}"""
    return {k.strip(): v.strip() for k, v in _FIELD.findall(subject)}


async def corporate_actions(db: AsyncSession, today: date) -> list[dict]:
    """Upcoming ex-dates from NSE's corporate actions feed, soonest first."""
    from app.services.nse_market import action_kind

    out = []
    for f in await _recent(db, ("corporate_actions",), datetime.combine(today - timedelta(days=KEEP_DAYS), datetime.min.time())):
        title, _, rest = (f.subject or "").partition(" | ")
        ex = _DATE.search(title)
        ex_date = _when(ex.group(1)) if ex else None
        if not ex_date or ex_date.date() < today:
            continue
        fields = _fields(rest)
        purpose = fields.get("PURPOSE") or rest
        record = _when(fields.get("RECORD DATE"))
        out.append({"ticker": _ticker(f), "company": f.company, "subject": purpose, "kind": action_kind(purpose),
                    "ex_date": ex_date.date().isoformat(), "record_date": record.date().isoformat() if record else None})
    unique = {(a["company"], a["ex_date"], a["subject"]): a for a in out}
    return sorted(unique.values(), key=lambda a: a["ex_date"])


async def upcoming_results(db: AsyncSession, today: date) -> list[dict]:
    """Results dates from today on: board meetings NSE announced, then Yahoo's expected dates for the rest."""
    out: dict[str, dict] = {}
    for f in await _recent(db, ("board_meetings",), datetime.combine(today - timedelta(days=60), datetime.min.time())):
        title, _, rest = (f.subject or "").partition(" | ")
        when = _DATE.search(title) or _DATE.search(rest)
        meeting = _when(when.group(1)) if when else None
        purpose = _fields(rest).get("PURPOSE") or rest
        if meeting and meeting.date() >= today and "result" in purpose.lower():
            key = f.ticker or f.company
            out.setdefault(key, {"ticker": _ticker(f), "company": f.company, "date": meeting.date().isoformat(), "detail": purpose})
    expected = (await db.execute(
        select(Stock.ticker, Stock.name, Stock.next_results_date)
        .where(Stock.next_results_date >= today, Stock.ticker.like("%.NS"))
    )).all()
    for ticker, name, when in expected:
        out.setdefault(ticker, {"ticker": ticker, "company": name, "date": when.isoformat(), "detail": "Expected date (from Yahoo)"})
    return sorted(out.values(), key=lambda e: e["date"])[:300]


# ---------- Yahoo's next results dates

def _calendar_date(ticker: str) -> date | None:
    import yfinance as yf

    cal: Any = yf.Ticker(ticker).calendar or {}
    dates = cal.get("Earnings Date") if isinstance(cal, dict) else None
    first = dates[0] if isinstance(dates, list) and dates else None
    return first if isinstance(first, date) else None


async def refresh_results_dates(db: AsyncSession, batch: int = RESULTS_DATES_BATCH) -> int:
    """Check the tracked stocks least recently checked; returns how many got a date."""
    stale = utcnow() - timedelta(hours=20)
    stocks = list((await db.execute(
        select(Stock).where(Stock.ticker.like("%.NS"), or_(Stock.results_date_checked_at.is_(None), Stock.results_date_checked_at < stale))
        .order_by(Stock.results_date_checked_at.asc().nulls_first()).limit(batch)
    )).scalars())
    sem = asyncio.Semaphore(4)

    async def one(ticker: str) -> date | None:
        async with sem:
            try:
                return await asyncio.to_thread(_calendar_date, ticker)
            except Exception:  # Yahoo has no calendar for many small stocks; skip quietly
                return None

    found = await asyncio.gather(*(one(s.ticker) for s in stocks))
    now = utcnow()
    for stock, when in zip(stocks, found, strict=True):
        stock.next_results_date, stock.results_date_checked_at = when, now
    await db.commit()
    return sum(1 for d in found if d)


async def run_periodic_exchange_feeds() -> None:
    """Poll the exchange feeds every couple of minutes and refresh results dates every half hour."""
    from app.core.database import AsyncSessionLocal, run_exclusive

    last_dates = 0.0
    async with httpx.AsyncClient(headers=_HEADERS, timeout=30) as client:
        while True:
            try:
                async def feeds_job() -> None:
                    async with AsyncSessionLocal() as db:
                        added = await poll_feeds(db, client)
                        if added:
                            logger.info(f"Kept {added} new exchange filing(s)")

                await run_exclusive(FEEDS_LOCK_ID, feeds_job)
                loop_now = asyncio.get_running_loop().time()
                if loop_now - last_dates >= RESULTS_DATES_EVERY:
                    last_dates = loop_now

                    async def dates_job() -> None:
                        async with AsyncSessionLocal() as db:
                            await refresh_results_dates(db)

                    await run_exclusive(RESULTS_DATES_LOCK_ID, dates_job)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.error(f"Error polling exchange feeds: {e}", exc_info=True)
                sentry_sdk.capture_exception(e)
            await sleep_wall(POLL_SECONDS)
