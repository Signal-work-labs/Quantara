"""Declared quarterly results for tracked NSE stocks, from NSE's integrated filings.

Each results XBRL holds only the quarter and the year to date, so growth comes from stored rows:
a stock's latest quarter and the same quarter a year earlier (fetched once when missing).
"""

import asyncio
import re
from datetime import date, datetime, timedelta
from urllib.parse import quote

from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import settings
from app.core.logging import get_logger
from app.models.quarterly_result import AnnualResult, QuarterlyResult
from app.models.stock import Stock
from app.providers import filing as filing_provider
from app.services import nse_market

logger = get_logger(__name__)

FILINGS_PATH = "api/integrated-filing-results?index=equities&symbol={symbol}"
# NSE serves results XBRL from nsearchives.nseindia.in since its move to .in (all 80 sampled on 18 Dec)
NSE_FILING_HOSTS = frozenset({"nsearchives.nseindia.in", "nsearchives.nseindia.com", "archives.nseindia.com"})
MAX_XBRL_BYTES = 8 * 1024 * 1024
CHECKS_PER_PASS = 50  # each is two NSE calls plus a few XBRL downloads (one more NSE call a year); ~2,600 stocks a day
RECHECK_AFTER = timedelta(hours=24)
PAUSE_SECONDS = 0.5
# Results filed longer ago than this aren't news: a stock checked for the first time stores its old quarters
ALERT_WITHIN = timedelta(days=3)
KEEP_QUARTERS = 8  # two trailing years: also gives P/E history the quarters before the latest year
# NSE's older results API (ends Dec 2024) holds the audited years before integrated filings began in 2025
ANNUAL_PATH = "api/corporates-financial-results?index=equities&symbol={symbol}&period=Annual"
# Older audited years, filled in once per stock: each is one XBRL download, so a pass spends at most this many
ANNUAL_DOWNLOADS_PER_PASS = 100
MAX_ANNUAL_YEARS = 12  # a stock starts its fill-in only when the pass can pay for all of it
# A row on this date, with no figures, records that a stock's years were filled in (readers skip rows without revenue)
FILLED_IN = date(1900, 1, 1)
ACTIONS_PATH = "api/corporates-corporateActions?index=equities&symbol={symbol}"
_DIVIDEND = re.compile(r"dividend\s*-?\s*r[es]\.?\s*([\d.]+)", re.I)
_REVENUE_TAGS = ("RevenueFromOperations", "Income", "TotalIncome", "InterestEarned")
_PROFIT_TAGS = ("ProfitLossForPeriod", "ProfitLossForThePeriod", "NetProfitLossForThePeriod")
_EPS_TAGS = ("BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations", "BasicEarningsLossPerShareFromContinuingOperations",
             "BasicEarningsPerShareBeforeExtraordinaryItems")  # the last is the banking taxonomy's
_OWNERS_TAGS = ("ProfitOrLossAttributableToOwnersOfParent", "ProfitLossAttributableToOwnersOfParent")
_PBT_TAGS = ("ProfitBeforeTax", "ProfitLossFromOrdinaryActivitiesBeforeTax")


def _day(value: str | None) -> date | None:
    for fmt in ("%d-%b-%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(value).strip().title(), fmt).date()
        except ValueError:
            continue
    return None


def _when(value: str | None) -> datetime | None:
    try:
        return datetime.strptime(str(value).strip(), "%d-%b-%Y %H:%M:%S")
    except ValueError:
        return None


def pick_filings(rows: list[dict]) -> dict[date, dict]:
    """Quarter end -> the financial filing to use: consolidated when filed, newest revision."""
    best: dict[date, dict] = {}
    for row in rows:
        if not str(row.get("type", "")).endswith("Financials") or not row.get("xbrl"):
            continue
        quarter = _day(row.get("qe_Date"))
        if quarter is None:
            continue
        rank = (row.get("consolidated") == "Consolidated", _when(row.get("creation_Date")) or datetime.min)
        current = best.get(quarter)
        if current is None or rank > (current.get("consolidated") == "Consolidated", _when(current.get("creation_Date")) or datetime.min):
            best[quarter] = row
    return best


def dividends_ttm(rows: list[dict], today: date) -> float | None:
    """Rupees a share that went ex in the year to `today`, from NSE's corporate actions; None when they can't say."""
    dated = [(d, str(r.get("subject") or "")) for r in rows if (d := _day(r.get("exDate"))) and r.get("series", "EQ") == "EQ"]
    if not dated or (len(rows) >= 20 and min(d for d, _ in dated) > today - timedelta(days=365)):
        return None  # nothing listed, or the list (20 at most) may stop inside the year
    total = 0.0
    for when, subject in dated:
        if not today - timedelta(days=365) < when <= today:
            continue
        if "distribution" in subject.lower():
            return None  # a REIT or InvIT: its payout isn't only dividend
        if "dividend" in subject.lower():
            amounts = _DIVIDEND.findall(subject)
            if not amounts:
                return None  # a form we don't read (a percentage of face value): leave Yahoo's figure
            total += sum(float(a.rstrip(".")) for a in amounts)
    return round(total, 4)


def pick_annual(rows: list[dict], consolidated: bool) -> dict[date, str]:
    """Year end -> XBRL link of each audited year on the basis asked for, newest filing first wins."""
    out: dict[date, str] = {}
    for row in sorted(rows, key=lambda r: _when(r.get("broadCastDate")) or datetime.min, reverse=True):
        year_end = _day(row.get("toDate"))
        if (year_end and row.get("xbrl") and str(row.get("xbrl")).endswith(".xml")
                and (row.get("consolidated") == "Consolidated") == consolidated):
            out.setdefault(year_end, row["xbrl"])
    return out


def base_year(year_ends: list[date], latest: date) -> date | None:
    """The year end 2.5 to 3.5 years before the `latest` quarter, nearest 3 years: the start of 3-year growth."""
    spans = [(abs((latest - y).days - 1096), y) for y in year_ends if 913 <= (latest - y).days <= 1279]
    return min(spans)[1] if spans else None


def cagr(now: float | None, base: float | None, years: float) -> float | None:
    if not now or not base or now <= 0 or base <= 0 or years <= 0:
        return None
    yearly: float = (now / base) ** (1 / years)
    return round((yearly - 1) * 100, 2)


def _value(xml: str, tags: tuple[str, ...], context: str = "OneD") -> float | None:
    """The first of `tags` filed for `context`: OneD is the quarter itself, OneI the balance sheet at its end."""
    for tag in tags:
        m = re.search(rf'<[\w-]+:{tag} contextRef="{context}"[^>]*>\s*([-\d.]+)\s*<', xml)
        if m:
            try:
                return float(m.group(1))
            except ValueError:
                continue
    return None


_FOUR_D = re.compile(r"""<[\w-]*:?context id=["']FourD["']>(.*?)</[\w-]*:?context>""", re.S)


def full_year_end(xml: str) -> date | None:
    """The year end when the filing's year-to-date column (FourD) spans a whole year, as a year's last quarter does;
    earlier quarters carry 6 or 9 months there."""
    m = _FOUR_D.search(xml)
    if not m:
        return None
    period = dict(re.findall(r"<[\w-]*:?(startDate|endDate)>\s*([\d-]+)\s*<", m.group(1)))
    try:
        start, end = date.fromisoformat(period["startDate"]), date.fromisoformat(period["endDate"])
    except (KeyError, ValueError):
        return None
    return end if 355 <= (end - start).days <= 375 else None


def _year_values(xml: str) -> dict[str, float | None]:
    return {"revenue": _value(xml, _REVENUE_TAGS, "FourD"), "profit": _value(xml, _PROFIT_TAGS, "FourD")}


def _total(*values: float | None) -> float | None:
    return None if all(v is None for v in values) else sum(v or 0 for v in values)


def parse_result_xbrl(xml: str) -> dict:
    """The quarter's revenue, profit, EPS, PBT and finance costs, and the balance sheet when the filing has one."""
    def at_end(*tags: str) -> float | None:
        return _value(xml, tags, "OneI")

    return {
        "revenue": _value(xml, _REVENUE_TAGS), "profit": _value(xml, _PROFIT_TAGS), "eps": _value(xml, _EPS_TAGS),
        "owners_profit": _value(xml, _OWNERS_TAGS), "pbt": _value(xml, _PBT_TAGS), "finance_costs": _value(xml, ("FinanceCosts",)),
        "equity": at_end("Equity"),
        # Banks file share capital and reserves instead of an equity total
        "owners_equity": at_end("EquityAttributableToOwnersOfParent") or _total(at_end("Capital"), at_end("ReservesAndSurplus")),
        # Only the Ind AS split: a bank's "Borrowings" sit beside deposits, so a bank D/E would mislead
        "borrowings": _total(at_end("BorrowingsCurrent"), at_end("BorrowingsNoncurrent")),
        "assets": at_end("Assets"), "current_liabilities": at_end("CurrentLiabilities"),
        "cash": at_end("CashAndCashEquivalents", "CashAndCashEquivalentsCashFlowStatement"),
        # Year to date (FourD): half-year and year-end filings carry the cash-flow statement
        "operating_cash_flow": _value(xml, ("CashFlowsFromUsedInOperatingActivities",), "FourD"),
        "capex": _value(xml, ("PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",), "FourD"),
    }


def growth(now: float | None, before: float | None) -> float | None:
    """Percent change; None when either side is missing or the base is zero or negative."""
    if now is None or before is None or before <= 0:
        return None
    return round((now / before - 1) * 100, 1)


def nse_metrics(quarters: list[QuarterlyResult], price: float | None, market_cap: float | None,
                base: AnnualResult | None = None, dividend_ps: float | None = None) -> dict[str, float | None]:
    """Valuation and quality figures from the company's own filings; only the dividend yield without four quarters in a row.

    Uses `quarters` newest first; a key is left out when the filings can't give it, so Yahoo's value stays.
    P/E is price / the year's EPS. ROE, debt/equity and ROCE use the latest balance sheet in `quarters`.
    3-year growth compares the last four quarters with the audited year `base`, annualised over the exact span.
    """
    paid: dict[str, float | None] = {}
    if dividend_ps is not None and price and price > 0:
        paid["dividend_yield_pct"] = round(dividend_ps / price * 100, 2)
    year = quarters[:4]
    if (len(year) < 4 or len({q.consolidated for q in year}) > 1 or not 250 <= (year[0].quarter_end - year[3].quarter_end).days <= 290
            or any(q.revenue is None or q.profit is None for q in year)):
        return paid

    def summed(field: str) -> float | None:
        values = [getattr(q, field) for q in year]
        return None if any(v is None for v in values) else sum(values)

    revenue, profit = summed("revenue") or 0.0, summed("profit") or 0.0
    margin = profit / revenue * 100 if revenue > 0 else None
    out: dict[str, float | None] = paid | {"profit_margin_pct": round(margin, 2) if margin is not None and abs(margin) <= 1000 else None}
    if base is not None and base.consolidated == year[0].consolidated and base.revenue is not None:
        span = (year[0].quarter_end - base.year_end).days / 365.25
        out["revenue_cagr_3y_pct"] = cagr(revenue, base.revenue, span)
        out["profit_cagr_3y_pct"] = cagr(profit, base.profit, span)
    eps = summed("eps")
    if price and eps is not None:
        pe = price / eps if eps > 0 else None
        # Older quarters' EPS isn't restated after a split or bonus, which inflates the sum; group profit
        # (minorities included) gives a P/E a little under the true one, so far under it means a split
        if pe is None or not (market_cap and profit > 0 and pe < 0.8 * market_cap / profit):
            out["pe_ratio"] = round(pe, 2) if pe is not None else None
    year_ago = next((q for q in quarters[1:] if abs((year[0].quarter_end - q.quarter_end).days - 365) <= 10), None)
    if year_ago is not None and year_ago.consolidated == year[0].consolidated:
        out["revenue_growth_pct"] = growth(year[0].revenue, year_ago.revenue)

    sheet = next((q for q in year if q.assets is not None or q.owners_equity is not None), None)
    if sheet is None:
        return out
    owners_profit = summed("owners_profit")
    owners_profit = profit if owners_profit is None else owners_profit
    if sheet.owners_equity and sheet.owners_equity > 0:
        out["roe_pct"] = round(owners_profit / sheet.owners_equity * 100, 2)
    equity = sheet.equity or sheet.owners_equity
    if sheet.borrowings is not None and equity and equity > 0:
        out["debt_to_equity"] = round(sheet.borrowings / equity, 2)
    pbt, finance = summed("pbt"), summed("finance_costs")
    if pbt is not None and finance is not None and sheet.assets is not None and sheet.current_liabilities is not None:
        employed = sheet.assets - sheet.current_liabilities
        if employed > 0:
            out["roce_pct"] = round((pbt + finance) / employed * 100, 2)
    return out


async def apply_nse_metrics(db: AsyncSession, stock: Stock) -> None:
    """Overwrite Yahoo's P/E, margin and revenue growth with figures from NSE filings, when there are enough."""
    quarters = (await db.execute(
        select(QuarterlyResult).where(QuarterlyResult.ticker == stock.ticker)
        .order_by(QuarterlyResult.quarter_end.desc()).limit(KEEP_QUARTERS)
    )).scalars().all()
    base = None
    if quarters:
        years = (await db.execute(select(AnnualResult).where(
            AnnualResult.ticker == stock.ticker, AnnualResult.consolidated == quarters[0].consolidated,
            AnnualResult.revenue.is_not(None),
        ))).scalars().all()
        start = base_year([y.year_end for y in years], quarters[0].quarter_end)
        base = next((y for y in years if y.year_end == start), None)
    for field, value in nse_metrics(list(quarters), stock.price, stock.market_cap, base, stock.dividend_ps_ttm).items():
        setattr(stock, field, value)


async def _download_xml(ticker: str, url: str) -> str | None:
    try:
        body, _, _ = await filing_provider._download(url, allowed_hosts=NSE_FILING_HOSTS, max_bytes=MAX_XBRL_BYTES)
    except filing_provider.FilingError as e:
        logger.warning(f"Annual XBRL unavailable for {ticker}: {e}")
        return None
    return body.decode("utf-8-sig", errors="replace")


async def _put_year(db: AsyncSession, ticker: str, year_end: date, consolidated: bool, values: dict) -> None:
    row = {"ticker": ticker, "year_end": year_end, "consolidated": consolidated, **values}
    await db.execute(insert(AnnualResult).values(row).on_conflict_do_update(
        index_elements=["ticker", "year_end", "consolidated"], set_=values))


async def _store_annual_years(db: AsyncSession, ticker: str, latest: date, consolidated: bool,
                              filings: dict[date, dict], budget: int) -> int:
    """Store the audited year 3-year growth starts from (a row with no revenue records that it wasn't found), and
    once per stock, while `budget` downloads last, every other year: NSE's older annual list (to FY2024) and the
    year-end quarters of integrated filings (FY2025 on), which carry the whole year. Returns downloads spent on the
    fill-in."""
    have = set((await db.execute(select(AnnualResult.year_end).where(
        AnnualResult.ticker == ticker, AnnualResult.consolidated == consolidated))).scalars().all())
    need_base = base_year(list(have), latest) is None
    # shortcut: a failed download leaves that year out for good; add a retry if the logs show many
    fill_in = FILLED_IN not in have and budget >= MAX_ANNUAL_YEARS
    if not need_base and not fill_in:
        return 0
    data = await nse_market.nse_json(ANNUAL_PATH.format(symbol=quote(ticker.removesuffix(".NS"), safe="")), ttl=0)
    links = pick_annual(data if isinstance(data, list) else [], consolidated)
    if need_base:
        year = base_year(list(links), latest)
        values: dict = {"revenue": None, "profit": None}
        if year is not None:
            xml = await _download_xml(ticker, links[year])
            if xml is None:
                return 0  # tried again at the next check
            values = _year_values(xml)
        base = year or latest.replace(year=latest.year - 3)
        await db.execute(insert(AnnualResult).values(
            {"ticker": ticker, "year_end": base, "consolidated": consolidated, **values}).on_conflict_do_nothing())
        have.add(base)
    if not fill_in:
        return 0
    year_end = next(iter(links), date(2000, 3, 31))  # the company's year end; most close theirs on 31 March
    urls = {y: u for y, u in links.items() if y not in have}
    urls |= {q: f["xbrl"] for q, f in filings.items()
             if (q.month, q.day) == (year_end.month, year_end.day) and q not in have and q not in urls
             and isinstance(f.get("xbrl"), str) and (f.get("consolidated") == "Consolidated") == consolidated}
    spent = 0
    for year, url in sorted(urls.items(), reverse=True)[:MAX_ANNUAL_YEARS]:
        xml = await _download_xml(ticker, url)
        spent += 1
        if xml is None:
            continue
        if year in links or full_year_end(xml) == year:
            await _put_year(db, ticker, year, consolidated, _year_values(xml))
    await _put_year(db, ticker, FILLED_IN, consolidated, {"revenue": None, "profit": None})
    return spent


def _pdf(url: str | None) -> str | None:
    """NSE sends a missing attachment as the text "null" inside the URL."""
    return url if url and url.startswith("https://") and not url.endswith("/null") else None


async def _store(db: AsyncSession, ticker: str, quarter: date, filing: dict) -> bool:
    url = filing.get("xbrl")
    if not isinstance(url, str):
        return False
    try:
        body, _, _ = await filing_provider._download(
            url, allowed_hosts=NSE_FILING_HOSTS, max_bytes=MAX_XBRL_BYTES
        )
    except filing_provider.FilingError as e:
        logger.warning(f"Results XBRL unavailable for {ticker} {quarter}: {e}")
        return False
    xml = body.decode("utf-8-sig", errors="replace")
    values = parse_result_xbrl(xml)
    if values["revenue"] is None and values["profit"] is None:
        return False
    consolidated = filing.get("consolidated") == "Consolidated"
    if full_year_end(xml) == quarter:  # a year's last quarter: keep the whole year too
        await _put_year(db, ticker, quarter, consolidated, _year_values(xml))
    row = {"ticker": ticker, "quarter_end": quarter, "consolidated": consolidated,
           "filed_at": _when(filing.get("creation_Date")), "pdf_url": _pdf(filing.get("pdf_attach")), **values}
    await db.execute(insert(QuarterlyResult).values(row).on_conflict_do_update(
        index_elements=["ticker", "quarter_end"], set_={k: v for k, v in row.items() if k not in ("ticker", "quarter_end")}
    ))
    return True


def _money(rupees: float) -> str:
    return f"{'loss ' if rupees < 0 else ''}₹{abs(rupees) / 1e7:,.0f} Cr"


def _change(now: float | None, before: QuarterlyResult | None, field: str, label: str) -> str | None:
    """"+12% on a year ago", or None when there's nothing fair to compare (missing, or a loss before)."""
    change = growth(now, getattr(before, field) if before else None)
    return None if change is None else f"{change:+.0f}% on {label}"


def _margin(r: QuarterlyResult | None) -> float | None:
    return r.profit / r.revenue * 100 if r and r.profit is not None and r.revenue else None


def results_alert(name: str, ticker: str, why: str, latest: QuarterlyResult,
                  previous: QuarterlyResult | None, year_ago: QuarterlyResult | None) -> str:
    """One Slack card: the quarter's revenue, profit, margin and EPS against last quarter and a year ago."""
    lines = [f"*Results · {name} · quarter to {latest.quarter_end:%d %b %Y}*",
             f"{'Consolidated' if latest.consolidated else 'Standalone'} · {why}"]
    for label, field in (("Revenue", "revenue"), ("Profit", "profit")):
        now = getattr(latest, field)
        if now is not None:
            changes = [c for c in (_change(now, previous, field, "last quarter"), _change(now, year_ago, field, "a year ago")) if c]
            lines.append(" · ".join([f"{label} {_money(now)}", *changes]))
    margin = _margin(latest)
    if margin is not None:
        before = [f"{m:.1f}% {when}" for m, when in ((_margin(previous), "last quarter"), (_margin(year_ago), "a year ago")) if m is not None]
        lines.append(f"Net margin {margin:.1f}%" + (f" ({', '.join(before)})" if before else ""))
    if latest.eps is not None:
        lines.append(f"EPS ₹{latest.eps:,.2f}" + (f" (₹{year_ago.eps:,.2f} a year ago)" if year_ago and year_ago.eps is not None else ""))
    links = [f"<{settings.frontend_url.rstrip('/')}/research/{ticker}|Open in Quantara>"]
    if latest.pdf_url:
        links.append(f"<{latest.pdf_url}|Results PDF>")
    lines.append(" · ".join(links))
    return "\n".join(lines)


async def alert_new_results(db: AsyncSession, new: dict[str, tuple[date, date | None, date | None]]) -> int:
    """DM each Slack-linked holder or watcher the numbers of a newly filed quarter; returns messages sent.

    `new` maps ticker -> (latest quarter, previous quarter, year-ago quarter).
    """
    from app.services.exchange_feeds import alert_recipients, owners_of
    from app.services.notify import notify_user

    rows = {}
    for ticker, quarters in new.items():
        latest, previous, year_ago = [await db.get(QuarterlyResult, (ticker, q)) if q else None for q in quarters]
        if latest and latest.filed_at and latest.filed_at >= utcnow() - ALERT_WITHIN:
            rows[ticker] = (latest, previous, year_ago)
    if not rows:
        return 0
    names = dict((await db.execute(select(Stock.ticker, Stock.name).where(Stock.ticker.in_(rows)))).tuples().all())
    sent = 0
    for user_id, tickers in (await alert_recipients(db, await owners_of(db, set(rows)))).items():
        cards = [results_alert(names.get(t) or t.removesuffix(".NS"), t, why, *rows[t]) for t, why in sorted(tickers.items())]
        sent += await notify_user(db, user_id, "New results on your stocks", "\n\n".join(cards))
    return sent


async def refresh_results(db: AsyncSession, limit: int = CHECKS_PER_PASS) -> int:
    """Check the stocks least recently checked for a new quarter; returns how many quarters were stored."""
    due = (await db.execute(
        select(Stock).where(Stock.ticker.like("%.NS"))
        .where(or_(Stock.results_checked_at.is_(None), Stock.results_checked_at < utcnow() - RECHECK_AFTER))
        .order_by(Stock.results_checked_at.asc().nulls_first()).limit(limit)
    )).scalars().all()
    stored = 0
    budget = ANNUAL_DOWNLOADS_PER_PASS
    new: dict[str, tuple[date, date | None, date | None]] = {}
    for stock in due:
        symbol = quote(stock.ticker.removesuffix(".NS"), safe="")  # M&M: a bare & ends the query value
        data = await nse_market.nse_json(FILINGS_PATH.format(symbol=symbol), ttl=0)
        stock.results_checked_at = utcnow()
        rows = data.get("data") if isinstance(data, dict) else None
        filings = pick_filings(rows or [])
        actions = await nse_market.nse_json(ACTIONS_PATH.format(symbol=symbol), ttl=0)
        if isinstance(actions, list):
            stock.dividend_ps_ttm = dividends_ttm(actions, utcnow().date())
        if filings:
            rows_before = (await db.execute(select(
                QuarterlyResult.quarter_end, QuarterlyResult.pbt, QuarterlyResult.eps,
                QuarterlyResult.assets, QuarterlyResult.operating_cash_flow,
            ).where(QuarterlyResult.ticker == stock.ticker))).tuples().all()
            stored_before = {q for q, *_ in rows_before}
            # A row without PBT or EPS, or a balance sheet without its cash flow, was stored before those were read:
            # fetch it again. shortcut: a filing that truly lacks one is fetched every day; add a parsed-at column if that grows
            have = {q for q, pbt, eps, assets, ocf in rows_before
                    if pbt is not None and eps is not None and (assets is None or ocf is not None)}
            latest = max(filings)
            year_ago = next((q for q in filings if abs((latest - q).days - 365) <= 10), None)
            previous = next((q for q in sorted(filings, reverse=True) if q < latest), None)
            wanted = set(sorted(filings, reverse=True)[:KEEP_QUARTERS]) | {q for q in (year_ago, previous) if q is not None}
            for quarter in wanted - have:
                ok = await _store(db, stock.ticker, quarter, filings[quarter])
                stored += ok
                if ok and quarter == latest and latest not in stored_before:
                    new[stock.ticker] = (latest, previous, year_ago)
            basis = await db.get(QuarterlyResult, (stock.ticker, latest))
            if basis is not None:
                budget -= await _store_annual_years(db, stock.ticker, latest, basis.consolidated, filings, budget)
        await apply_nse_metrics(db, stock)  # also without filings: the dividend yield needs only corporate actions
        await db.commit()
        await asyncio.sleep(PAUSE_SECONDS)
    if due:
        logger.info(f"Results: checked {len(due)} stocks, stored {stored} quarters")
    if new:
        await alert_new_results(db, new)
    return stored


async def declared_results(db: AsyncSession, days: int = 45) -> list[dict]:
    """Latest declared quarter per tracked stock filed in the last `days`, with year-on-year and quarter-on-quarter growth."""
    since = utcnow() - timedelta(days=days)
    rows = (await db.execute(
        select(QuarterlyResult, Stock.name, Stock.sector, Stock.market_cap)
        .join(Stock, Stock.ticker == QuarterlyResult.ticker)
        .order_by(QuarterlyResult.ticker, QuarterlyResult.quarter_end.desc())
    )).all()
    by_ticker: dict[str, list] = {}
    for r in rows:
        by_ticker.setdefault(r[0].ticker, []).append(r)
    out = []
    for ticker, quarters in by_ticker.items():
        latest, name, sector, cap = quarters[0]
        if latest.filed_at is None or latest.filed_at < since:
            continue
        older = {q[0].quarter_end: q[0] for q in quarters[1:]}
        year_ago = next((v for k, v in older.items() if abs((latest.quarter_end - k).days - 365) <= 10), None)
        previous = next((older[k] for k in sorted(older, reverse=True) if k < latest.quarter_end), None)
        out.append({
            "ticker": ticker, "name": name, "sector": sector, "market_cap": cap,
            "quarter_end": latest.quarter_end.isoformat(), "filed_at": latest.filed_at.isoformat(),
            "consolidated": latest.consolidated, "revenue": latest.revenue, "profit": latest.profit, "eps": latest.eps,
            "revenue_yoy_pct": growth(latest.revenue, year_ago.revenue if year_ago else None),
            "profit_yoy_pct": growth(latest.profit, year_ago.profit if year_ago else None),
            "revenue_qoq_pct": growth(latest.revenue, previous.revenue if previous else None),
            "profit_qoq_pct": growth(latest.profit, previous.profit if previous else None),
            "pdf_url": latest.pdf_url,
        })
    return sorted(out, key=lambda r: r["filed_at"], reverse=True)
