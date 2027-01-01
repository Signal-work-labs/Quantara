"""Declared results from NSE integrated filings, and the cross-company filings feed."""

from datetime import date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select

from app.api.v1.market import parse_announcements
from app.core.clock import utcnow
from app.models.quarterly_result import AnnualResult, QuarterlyResult
from app.models.stock import Stock
from app.services import earnings, nse_market
from app.services.earnings import (
    base_year,
    dividends_ttm,
    growth,
    nse_metrics,
    parse_result_xbrl,
    pick_annual,
    pick_filings,
)


def _xbrl(revenue: float, profit: float) -> str:
    return f"""<xbrli:xbrl><in-bse-fin:RevenueFromOperations contextRef="OneD" unitRef="INR" decimals="-5">{revenue}</in-bse-fin:RevenueFromOperations>
<in-bse-fin:RevenueFromOperations contextRef="FourD" unitRef="INR" decimals="-5">{revenue * 2}</in-bse-fin:RevenueFromOperations>
<in-bse-fin:ProfitLossForPeriod contextRef="OneD" unitRef="INR" decimals="-5">{profit}</in-bse-fin:ProfitLossForPeriod>
<in-bse-fin:BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations contextRef="OneD" unitRef="INRPerShare" decimals="2">4.5</in-bse-fin:BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations></xbrli:xbrl>"""


def _year_xbrl(start: str, end: str, revenue: float, profit: float) -> str:
    """A filing whose year-to-date column (FourD) runs from `start` to `end`."""
    return f"""<xbrli:xbrl><xbrli:context id="FourD"><xbrli:entity><xbrli:identifier scheme="x">1</xbrli:identifier></xbrli:entity>
<xbrli:period><xbrli:startDate>{start}</xbrli:startDate><xbrli:endDate>{end}</xbrli:endDate></xbrli:period></xbrli:context>
<in-bse-fin:RevenueFromOperations contextRef="OneD" unitRef="INR" decimals="-5">{revenue / 4}</in-bse-fin:RevenueFromOperations>
<in-bse-fin:RevenueFromOperations contextRef="FourD" unitRef="INR" decimals="-5">{revenue}</in-bse-fin:RevenueFromOperations>
<in-bse-fin:ProfitLossForPeriod contextRef="OneD" unitRef="INR" decimals="-5">{profit / 4}</in-bse-fin:ProfitLossForPeriod>
<in-bse-fin:ProfitLossForPeriod contextRef="FourD" unitRef="INR" decimals="-5">{profit}</in-bse-fin:ProfitLossForPeriod></xbrli:xbrl>"""


def test_only_a_year_end_quarter_counts_as_the_whole_year():
    assert earnings.full_year_end(_year_xbrl("2025-04-01", "2026-03-31", 4000, 400)) == date(2026, 3, 31)
    assert earnings.full_year_end(_year_xbrl("2025-04-01", "2025-12-31", 3000, 300)) is None  # nine months to date
    assert earnings.full_year_end(_xbrl(1000, 100)) is None  # no FourD context


def _filing(qe: str, basis: str, created: str, xbrl: str) -> dict:
    return {"type": "Integrated Filing- Financials", "qe_Date": qe, "consolidated": basis, "creation_Date": created,
            "xbrl": f"https://nsearchives.nseindia.in/{xbrl}", "pdf_attach": f"https://nsearchives.example.com/{qe}.pdf"}


def test_xbrl_reads_the_quarter_not_the_year_to_date():
    got = parse_result_xbrl(_xbrl(1000.0, 150.0))
    assert {k: got[k] for k in ("revenue", "profit", "eps")} == {"revenue": 1000.0, "profit": 150.0, "eps": 4.5}
    assert growth(120, 100) == 20.0 and growth(50, -10) is None and growth(None, 5) is None


def test_consolidated_and_newest_revision_win():
    rows = [
        _filing("30-SEP-2026", "Standalone", "08-Oct-2026 10:07:48", "s"),
        _filing("30-SEP-2026", "Consolidated", "08-Oct-2026 10:08:10", "c-old"),
        _filing("30-SEP-2026", "Consolidated", "09-Oct-2026 09:00:00", "c-new"),
        {"type": "Integrated Filing- Governance", "qe_Date": "30-SEP-2026", "xbrl": "g"},
        _filing("30-JUN-2026", "Standalone", "09-Jul-2026 06:36:12", "jun"),
    ]
    picked = pick_filings(rows)
    assert picked[date(2026, 9, 30)]["xbrl"] == "https://nsearchives.nseindia.in/c-new" and picked[date(2026, 6, 30)]["xbrl"] == "https://nsearchives.nseindia.in/jun"


@pytest.mark.asyncio
async def test_refresh_stores_latest_previous_and_year_ago_then_reports_growth(db_session, monkeypatch):
    db_session.add(Stock(ticker="TCS.NS", name="TCS", sector="Technology", price=1700.0))
    await db_session.commit()
    files = {"q-now": _xbrl(1200.0, 180.0), "q-prev": _xbrl(1100.0, 170.0), "q-ago": _xbrl(1000.0, 150.0), "q-old": _xbrl(900.0, 140.0),
             "fy23.xml": _xbrl(1500.0, 200.0)}
    filed = (utcnow() - timedelta(days=3)).strftime("%d-%b-%Y %H:%M:%S")

    today = utcnow().date()
    ex = lambda days: (today - timedelta(days=days)).strftime("%d-%b-%Y")  # noqa: E731

    async def listing(path: str, ttl: float = 0):
        assert "symbol=TCS" in path and ttl == 0
        if "corporateActions" in path:
            return [{"subject": "Interim Dividend - Rs 10 Per Share", "exDate": ex(30), "series": "EQ"},
                    {"subject": "Final Dividend - Rs 24 Per Share", "exDate": ex(200), "series": "EQ"},
                    {"subject": "Dividend - Rs 99 Per Share", "exDate": ex(400), "series": "EQ"}]  # over a year ago
        if "period=Annual" in path:
            return [{"toDate": "31-Mar-2023", "consolidated": "Consolidated", "xbrl": "https://nsearchives.nseindia.in/fy23.xml", "broadCastDate": "12-Apr-2023 10:00:00"},
                    {"toDate": "31-Mar-2023", "consolidated": "Non-Consolidated", "xbrl": "https://nsearchives.nseindia.in/fy23s.xml", "broadCastDate": "12-Apr-2023 10:00:00"}]
        return {"data": [_filing("30-SEP-2026", "Consolidated", filed, "q-now"), _filing("30-JUN-2026", "Consolidated", "09-Jul-2026 06:36:12", "q-prev"),
                         _filing("30-SEP-2025", "Consolidated", "09-Oct-2025 06:36:12", "q-ago"), _filing("30-JUN-2025", "Consolidated", "09-Jul-2025 06:36:12", "q-old")]}

    async def handle(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=files[str(request.url).rsplit("/", 1)[-1]], request=request)

    monkeypatch.setattr(nse_market, "nse_json", listing)
    async def addresses(_):
        return ("93.184.215.14",)

    monkeypatch.setattr(earnings.filing_provider, "_public_addresses", addresses)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", handle)
    monkeypatch.setattr(earnings, "PAUSE_SECONDS", 0)
    assert await earnings.refresh_results(db_session) == 4  # the latest five quarters: a trailing year and a year ago
    assert await earnings.refresh_results(db_session) == 0  # checked within a day: skipped

    [row] = await earnings.declared_results(db_session)
    assert row["ticker"] == "TCS.NS" and row["quarter_end"] == "2026-09-30" and row["consolidated"] is True
    assert row["revenue_yoy_pct"] == 20.0 and row["profit_yoy_pct"] == 20.0
    assert row["revenue_qoq_pct"] == 9.1 and row["profit_qoq_pct"] == 5.9
    stock = await db_session.get(Stock, "TCS.NS")
    assert stock.dividend_ps_ttm == 34.0 and stock.dividend_yield_pct == 2.0  # 10 + 24 in the year, on 1,700
    fy23 = await db_session.get(AnnualResult, ("TCS.NS", date(2023, 3, 31), True))
    assert fy23.revenue == 3000.0 and fy23.profit is None  # the year's figures (FourD); profit has only a quarter here


@pytest.mark.asyncio
async def test_a_stock_fills_in_its_audited_years_once_within_the_pass_budget(db_session, monkeypatch):
    db_session.add_all([Stock(ticker="FILL.NS", name="Fill", price=100.0),
                        AnnualResult(ticker="FILL.NS", year_end=date(2023, 3, 31), consolidated=True, revenue=3000.0, profit=300.0)])
    await db_session.commit()
    files = {"q-sep": _xbrl(1200.0, 120.0), "q-mar": _year_xbrl("2025-04-01", "2026-03-31", 4400.0, 440.0),
             "fy22.xml": _year_xbrl("2021-04-01", "2022-03-31", 2500.0, 250.0),
             "fy24.xml": _year_xbrl("2023-04-01", "2024-03-31", 3500.0, 350.0)}
    asked: list[str] = []

    async def listing(path: str, ttl: float = 0):
        asked.append(path)
        if "corporateActions" in path:
            return []
        if "period=Annual" in path:
            return [{"toDate": f"31-Mar-{y}", "consolidated": "Consolidated", "xbrl": f"https://nsearchives.nseindia.in/fy{y % 100}.xml",
                     "broadCastDate": f"12-May-{y} 10:00:00"} for y in (2022, 2023, 2024)]
        return {"data": [_filing("30-SEP-2026", "Consolidated", "09-Oct-2026 06:36:12", "q-sep"),
                         _filing("31-MAR-2026", "Consolidated", "09-May-2026 06:36:12", "q-mar")]}

    async def handle(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=files[str(request.url).rsplit("/", 1)[-1]], request=request)

    async def addresses(_):
        return ("93.184.215.14",)

    monkeypatch.setattr(nse_market, "nse_json", listing)
    monkeypatch.setattr(earnings.filing_provider, "_public_addresses", addresses)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", handle)
    monkeypatch.setattr(earnings, "PAUSE_SECONDS", 0)
    monkeypatch.setattr(earnings, "ANNUAL_DOWNLOADS_PER_PASS", earnings.MAX_ANNUAL_YEARS - 1)
    await earnings.refresh_results(db_session)
    assert not any("period=Annual" in p for p in asked)  # not enough budget left to fill in: not started

    monkeypatch.setattr(earnings, "ANNUAL_DOWNLOADS_PER_PASS", 100)
    (await db_session.get(Stock, "FILL.NS")).results_checked_at = None
    await db_session.commit()
    await earnings.refresh_results(db_session)
    years = (await db_session.execute(select(AnnualResult.year_end, AnnualResult.revenue)
                                      .where(AnnualResult.ticker == "FILL.NS", AnnualResult.revenue.is_not(None))
                                      .order_by(AnnualResult.year_end))).tuples().all()
    # FY22 and FY24 from NSE's annual list, FY26 from the March quarter's whole-year column, FY23 as it was
    assert years == [(date(2022, 3, 31), 2500.0), (date(2023, 3, 31), 3000.0), (date(2024, 3, 31), 3500.0), (date(2026, 3, 31), 4400.0)]
    assert await db_session.get(AnnualResult, ("FILL.NS", earnings.FILLED_IN, True)) is not None

    asked.clear()
    (await db_session.get(Stock, "FILL.NS")).results_checked_at = None
    await db_session.commit()
    await earnings.refresh_results(db_session)
    assert not any("period=Annual" in p for p in asked)  # filled in: NSE's annual list isn't asked again


@pytest.mark.asyncio
async def test_a_symbol_with_an_ampersand_is_encoded(db_session, monkeypatch):
    db_session.add(Stock(ticker="M&M.NS", name="Mahindra"))
    await db_session.commit()
    asked: list[str] = []

    async def listing(path: str, ttl: float = 0):
        asked.append(path)
        return {"data": []} if "integrated" in path else []

    monkeypatch.setattr(nse_market, "nse_json", listing)
    monkeypatch.setattr(earnings, "PAUSE_SECONDS", 0)
    await earnings.refresh_results(db_session)
    assert asked and all("symbol=M%26M" in a for a in asked)  # a bare & returned nothing for all 10 such stocks


@pytest.mark.asyncio
async def test_old_declarations_drop_out_of_the_tracker(db_session):
    db_session.add(Stock(ticker="OLD.NS", name="Old"))
    await db_session.flush()
    db_session.add(QuarterlyResult(ticker="OLD.NS", quarter_end=date(2026, 3, 31), consolidated=False, revenue=1, profit=1,
                                   filed_at=datetime(2026, 4, 20)))
    await db_session.commit()
    assert await earnings.declared_results(db_session, days=45) == []


def test_announcements_feed_is_newest_first_and_keeps_only_https_links():
    rows = [
        {"symbol": "A", "sm_name": "A Ltd", "desc": "Press Release", "attchmntText": "a", "sort_date": "2026-11-11 10:00:00", "attchmntFile": "https://nsearchives.nseindia.com/a.pdf"},
        {"symbol": "B", "sm_name": "B Ltd", "desc": "Updates", "attchmntText": "b", "sort_date": "2026-11-11 14:20:42", "attchmntFile": "javascript:alert(1)"},
    ]
    feed = parse_announcements(rows)
    assert [f.ticker for f in feed] == ["B.NS", "A.NS"] and feed[0].pdf_url is None and feed[1].pdf_url.endswith("a.pdf")


def test_results_card_compares_with_last_quarter_and_a_year_ago():
    def q(end, revenue, profit, eps=None):
        return QuarterlyResult(ticker="EXLABS.NS", quarter_end=end, consolidated=True, revenue=revenue, profit=profit, eps=eps,
                               pdf_url="https://www.example.com/r.pdf" if end.year == 2026 and end.month == 9 else None)

    latest = q(date(2026, 9, 30), 1.2e10, 1.2e9, 4.5)
    card = earnings.results_alert("Example Labs", "EXLABS.NS", "In your portfolio", latest,
                                  q(date(2026, 6, 30), 1.0e10, -1e8), q(date(2025, 9, 30), 1.0e10, 1.0e9, 3.75))
    lines = card.split("\n")
    assert lines[0] == "*Results · Example Labs · quarter to 30 Sep 2026*"
    assert lines[1] == "Consolidated · In your portfolio"
    assert lines[2] == "Revenue ₹1,200 Cr · +20% on last quarter · +20% on a year ago"
    assert lines[3] == "Profit ₹120 Cr · +20% on a year ago"  # no % against last quarter's loss
    assert lines[4] == "Net margin 10.0% (-1.0% last quarter, 10.0% a year ago)"
    assert lines[5] == "EPS ₹4.50 (₹3.75 a year ago)"
    assert "|Results PDF>" in lines[6]
    loss = earnings.results_alert("Example Labs", "EXLABS.NS", "On your watchlist", q(date(2026, 9, 30), None, -5e8), None, None)
    assert "Profit loss ₹50 Cr" in loss and "margin" not in loss


@pytest.mark.asyncio
async def test_new_results_are_sent_to_holders_but_old_quarters_are_not(db_session, monkeypatch):
    from sqlalchemy import select

    from app.core.config import settings
    from app.models.portfolio import Portfolio, PortfolioPosition
    from app.models.user import User
    from app.services import notify

    user = (await db_session.execute(select(User))).scalars().first()
    pf = Portfolio(user_id=user.id, name="Main")
    pf.positions.append(PortfolioPosition(ticker="EXLABS.NS", weight=1.0, shares=1, cost_basis=10))
    db_session.add_all([pf, Stock(ticker="EXLABS.NS", name="Example Labs"), Stock(ticker="OLD.NS", name="Old Co"),
        QuarterlyResult(ticker="EXLABS.NS", quarter_end=date(2026, 9, 30), consolidated=True, revenue=1e10, profit=1e9, filed_at=utcnow()),
        QuarterlyResult(ticker="OLD.NS", quarter_end=date(2026, 6, 30), consolidated=True, revenue=1e10, profit=1e9,
                        filed_at=utcnow() - timedelta(days=60))])
    pf2 = Portfolio(user_id=user.id, name="Other")
    pf2.positions.append(PortfolioPosition(ticker="OLD.NS", weight=1.0, shares=1, cost_basis=10))
    db_session.add(pf2)
    await db_session.commit()
    sent: list[tuple[str, int]] = []

    async def fake_slack(text, user_id=None):
        sent.append((text, user_id))
        return True

    monkeypatch.setattr(notify, "notify_slack", fake_slack)
    monkeypatch.setattr(settings, "slack_bot_token", "x")
    monkeypatch.setattr(settings, "slack_users", f"UEXAMPLE:{user.id}")

    new = {"EXLABS.NS": (date(2026, 9, 30), None, None), "OLD.NS": (date(2026, 6, 30), None, None)}
    assert await earnings.alert_new_results(db_session, new) == 1
    [(text, to)] = sent
    assert to == user.id and "Example Labs" in text and "Old Co" not in text  # first-time backfill isn't news


def test_missing_results_pdf_is_not_a_link():
    assert earnings._pdf("https://nsearchives.nseindia.com/corporate/null") is None
    assert earnings._pdf(None) is None
    assert earnings._pdf("https://nsearchives.nseindia.com/corporate/r.pdf") == "https://nsearchives.nseindia.com/corporate/r.pdf"


def _year(eps: float = 5.0, basis: bool = True, last: date = date(2026, 9, 30)) -> list[QuarterlyResult]:
    """Five quarters newest first: revenue 120, 110, 100, 100, 100 a quarter at 10% net margin."""
    ends = [last, date(2026, 6, 30), date(2026, 3, 31), date(2025, 12, 31), date(2025, 9, 30)]
    return [QuarterlyResult(ticker="X.NS", quarter_end=e, consolidated=basis, revenue=r, profit=r / 10, eps=eps)
            for e, r in zip(ends, [120.0, 110.0, 100.0, 100.0, 100.0], strict=True)]


def test_nse_metrics_from_a_trailing_year():
    # price 400 / EPS 20 = 20; margin 43 / 430; revenue 120 on 100 a year ago
    assert nse_metrics(_year(), price=400.0, market_cap=860.0) == {"profit_margin_pct": 10.0, "pe_ratio": 20.0, "revenue_growth_pct": 20.0}


def test_nse_metrics_need_four_quarters_in_a_row_on_one_basis():
    quarters = _year()
    assert nse_metrics(quarters[:3], 400.0, 860.0) == {}
    assert nse_metrics([quarters[0], *quarters[2:]], 400.0, 860.0) == {}  # a quarter missing: not a year
    mixed = _year()
    mixed[2].consolidated = False
    assert nse_metrics(mixed, 400.0, 860.0) == {}


def test_nse_metrics_leave_pe_to_yahoo_after_a_split_or_without_eps():
    # EPS summed across a 1:5 split (old quarters not restated) is far too high: P/E 4 against ~20 from profit
    split = _year()
    for q in split[1:4]:
        q.eps = 25.0
    assert "pe_ratio" not in nse_metrics(split, price=400.0, market_cap=860.0)
    no_eps = _year()
    no_eps[1].eps = None  # banks file EPS under tags we don't read
    assert "pe_ratio" not in nse_metrics(no_eps, 400.0, 860.0)


def test_nse_metrics_give_no_pe_for_a_loss():
    assert nse_metrics(_year(eps=-1.0), 400.0, 860.0)["pe_ratio"] is None


@pytest.mark.asyncio
async def test_fundamentals_pass_prefers_nse_figures_over_yahoo(db_session, monkeypatch):
    from app.services import price_service

    db_session.add_all([Stock(ticker="X.NS", name="X", price=400.0), *_year()])
    await db_session.commit()
    monkeypatch.setattr(price_service, "fetch_fundamentals", lambda t: {
        "market_cap": 860.0, "pe_ratio": 55.0, "profit_margin_pct": 30.0, "revenue_growth_pct": 2.0, "beta": 0.9})
    await price_service.refresh_fundamentals(db_session)
    stock = await db_session.get(Stock, "X.NS")
    assert (stock.pe_ratio, stock.profit_margin_pct, stock.revenue_growth_pct, stock.beta) == (20.0, 10.0, 20.0, 0.9)


def test_xbrl_reads_the_balance_sheet_and_bank_figures():
    ind_as = """<x><in-bse-fin:ProfitBeforeTax contextRef="OneD">186</in-bse-fin:ProfitBeforeTax>
<in-bse-fin:FinanceCosts contextRef="OneD">3</in-bse-fin:FinanceCosts><in-bse-fin:FinanceCosts contextRef="FourD">5</in-bse-fin:FinanceCosts>
<in-bse-fin:ProfitOrLossAttributableToOwnersOfParent contextRef="OneD">138</in-bse-fin:ProfitOrLossAttributableToOwnersOfParent>
<in-bse-fin:Equity contextRef="OneI">1200</in-bse-fin:Equity><in-bse-fin:EquityAttributableToOwnersOfParent contextRef="OneI">1190</in-bse-fin:EquityAttributableToOwnersOfParent>
<in-bse-fin:BorrowingsCurrent contextRef="OneI">10</in-bse-fin:BorrowingsCurrent><in-bse-fin:BorrowingsNoncurrent contextRef="OneI">30</in-bse-fin:BorrowingsNoncurrent>
<in-bse-fin:Assets contextRef="OneI">1900</in-bse-fin:Assets><in-bse-fin:CurrentLiabilities contextRef="OneI">580</in-bse-fin:CurrentLiabilities>
<in-bse-fin:CashAndCashEquivalents contextRef="OneI">70</in-bse-fin:CashAndCashEquivalents>
<in-bse-fin:CashFlowsFromUsedInOperatingActivities contextRef="FourD">250</in-bse-fin:CashFlowsFromUsedInOperatingActivities>
<in-bse-fin:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities contextRef="FourD">90</in-bse-fin:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities></x>"""
    got = parse_result_xbrl(ind_as)
    assert (got["pbt"], got["finance_costs"], got["owners_profit"]) == (186.0, 3.0, 138.0)
    assert (got["equity"], got["owners_equity"], got["borrowings"], got["assets"], got["current_liabilities"]) == (1200.0, 1190.0, 40.0, 1900.0, 580.0)
    assert (got["cash"], got["operating_cash_flow"], got["capex"]) == (70.0, 250.0, 90.0)
    bank = """<x><in-bse-bank:Capital contextRef="OneI">15</in-bse-bank:Capital><in-bse-bank:ReservesAndSurplus contextRef="OneI">600</in-bse-bank:ReservesAndSurplus>
<in-bse-bank:Borrowings contextRef="OneI">590</in-bse-bank:Borrowings>
<in-bse-bank:BasicEarningsPerShareBeforeExtraordinaryItems contextRef="OneD">13.43</in-bse-bank:BasicEarningsPerShareBeforeExtraordinaryItems></x>"""
    got = parse_result_xbrl(bank)
    assert (got["owners_equity"], got["borrowings"], got["eps"]) == (615.0, None, 13.43)  # no D/E for a bank
    assert parse_result_xbrl("<x/>")["equity"] is None  # a June or December filing has no balance sheet


def test_nse_metrics_roe_debt_and_roce_from_the_latest_balance_sheet():
    quarters = _year()
    for q in quarters[:4]:
        q.owners_profit, q.pbt, q.finance_costs = q.profit * 0.9, q.profit * 1.3, 1.0
    quarters[0].equity, quarters[0].owners_equity, quarters[0].borrowings = 200.0, 180.0, 50.0
    quarters[0].assets, quarters[0].current_liabilities = 300.0, 100.0
    got = nse_metrics(quarters, 400.0, 860.0)
    # owners' profit 38.7 / 180; borrowings 50 / 200; (PBT 55.9 + finance 4) / (300 - 100)
    assert (got["roe_pct"], got["debt_to_equity"], got["roce_pct"]) == (21.5, 0.25, 29.95)
    assert "roe_pct" not in nse_metrics(_year(), 400.0, 860.0)  # no balance sheet stored: Yahoo's stays


@pytest.mark.asyncio
# Stored before PBT was read; before the banks' EPS tag; a balance sheet stored before its cash flow was read
@pytest.mark.parametrize("pbt,eps,assets", [(None, 4.5, None), (240.0, None, None), (240.0, 4.5, 1900.0)])
async def test_rows_stored_before_the_balance_sheet_are_read_again_without_a_second_alert(db_session, monkeypatch, pbt, eps, assets):
    filed = (utcnow() - timedelta(days=1)).strftime("%d-%b-%Y %H:%M:%S")
    db_session.add_all([Stock(ticker="TCS.NS", name="TCS"),
                        QuarterlyResult(ticker="TCS.NS", quarter_end=date(2026, 9, 30), consolidated=True, revenue=1.0, profit=1.0,
                                        pbt=pbt, eps=eps, assets=assets, filed_at=utcnow() - timedelta(days=1))])
    await db_session.commit()
    sent: list = []

    async def listing(path: str, ttl: float = 0):
        return {"data": [_filing("30-SEP-2026", "Consolidated", filed, "q-now")]}

    async def handle(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=_xbrl(1200.0, 180.0).replace("</xbrli:xbrl>",
                              '<in-bse-fin:ProfitBeforeTax contextRef="OneD">240</in-bse-fin:ProfitBeforeTax></xbrli:xbrl>'), request=request)

    async def alert(db, new):
        sent.append(new)

    monkeypatch.setattr(nse_market, "nse_json", listing)
    async def addresses(_):
        return ("93.184.215.14",)

    monkeypatch.setattr(earnings.filing_provider, "_public_addresses", addresses)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", handle)
    monkeypatch.setattr(earnings, "PAUSE_SECONDS", 0)
    monkeypatch.setattr(earnings, "alert_new_results", alert)
    assert await earnings.refresh_results(db_session) == 1
    row = await db_session.get(QuarterlyResult, ("TCS.NS", date(2026, 9, 30)))
    await db_session.refresh(row)
    assert (row.revenue, row.pbt, row.eps) == (1200.0, 240.0, 4.5)
    assert sent == []  # holders were told about this quarter when it was first stored

@pytest.mark.asyncio
async def test_filing_download_rejects_non_exchange_host_before_dns(monkeypatch):
    async def unexpected_dns(_):
        pytest.fail("Only approved filing hosts may reach DNS")

    monkeypatch.setattr(earnings.filing_provider, "_public_addresses", unexpected_dns)
    with pytest.raises(earnings.filing_provider.FilingError, match="not approved"):
        await earnings.filing_provider._download(
            "https://example.com/report.xml", allowed_hosts=earnings.NSE_FILING_HOSTS
        )


@pytest.mark.asyncio
async def test_filing_download_enforces_body_limit_without_length(monkeypatch):
    async def addresses(_):
        return ("93.184.215.14",)

    class Body(httpx.AsyncByteStream):
        async def __aiter__(self):
            for chunk in (b"abcd", b"efgh"):
                yield chunk

    async def handle(self, request):
        return httpx.Response(200, stream=Body())

    monkeypatch.setattr(earnings.filing_provider, "_public_addresses", addresses)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", handle)
    with pytest.raises(earnings.filing_provider.FilingError, match="download limit"):
        await earnings.filing_provider._download(
            "https://nsearchives.nseindia.com/report.xml", allowed_hosts=earnings.NSE_FILING_HOSTS, max_bytes=5
        )

def test_dividends_over_the_last_year_from_corporate_actions():
    today = date(2026, 12, 18)
    rows = [
        {"subject": "Dividend - Rs 8 Per Share", "exDate": "27-May-2026", "series": "EQ"},
        {"subject": "Interim Dividend - Rs 6.50 Per Share", "exDate": "04-Feb-2026", "series": "EQ"},
        {"subject": "Bonus 1:1", "exDate": "01-Mar-2026", "series": "EQ"},
        {"subject": "Dividend - Rs 7.85 Per Share", "exDate": "28-May-2025", "series": "EQ"},
    ]
    assert dividends_ttm(rows, today) == 14.5
    both = [{"subject": "Interim Dividend Rs 11 Per Share/ Special Dividend Rs 46 Per Share", "exDate": "16-Jan-2026"},
            {"subject": "Interim Dividend- Rs 8 Per Share", "exDate": "14-Jul-2026"}, {"subject": "Buy Back", "exDate": "24-Nov-2024"}]
    assert dividends_ttm(both, today) == 65.0  # two amounts in one line, and the spacing NSE varies
    assert dividends_ttm([{"subject": "Annual General Meeting", "exDate": "01-Jun-2025"}], today) == 0.0  # pays nothing
    assert dividends_ttm([], today) is None
    assert dividends_ttm([{"subject": "Dividend - 150%", "exDate": "01-Jun-2026"}], today) is None  # a form not read
    assert dividends_ttm([{"subject": "Distribution - Rs 5 Per Unit", "exDate": "01-Jun-2026"}], today) is None  # REIT
    busy = [{"subject": "Dividend - Re 1 Per Share", "exDate": f"{d:02d}-Nov-2026"} for d in range(1, 21)]
    assert dividends_ttm(busy, today) is None  # 20 rows all inside the year: the list may be cut


def test_growth_starts_from_the_audited_year_about_three_years_back():
    rows = [{"toDate": "31-Mar-2023", "consolidated": "Consolidated", "xbrl": "https://x/old.xml", "broadCastDate": "10-Apr-2023 10:00:00"},
            {"toDate": "31-Mar-2023", "consolidated": "Consolidated", "xbrl": "https://x/new.xml", "broadCastDate": "11-Apr-2023 10:00:00"},
            {"toDate": "31-Mar-2024", "consolidated": "Non-Consolidated", "xbrl": "https://x/s.xml", "broadCastDate": "11-Apr-2024 10:00:00"}]
    assert pick_annual(rows, True) == {date(2023, 3, 31): "https://x/new.xml"}  # newest revision, consolidated only
    latest = date(2026, 9, 30)
    assert base_year([date(2023, 3, 31), date(2024, 3, 31), date(2022, 3, 31)], latest) == date(2023, 3, 31)  # both 183 days off 3 years: the longer span
    assert base_year([date(2024, 3, 31), date(2022, 3, 31)], latest) == date(2024, 3, 31)
    assert base_year([date(2022, 3, 31)], latest) is None  # 4.5 years: not a 3-year figure

    base = AnnualResult(ticker="X.NS", year_end=date(2023, 9, 30), consolidated=True, revenue=215.0, profit=21.5)
    got = nse_metrics(_year(), 400.0, 860.0, base, dividend_ps=8.0)
    # the trailing year (430 revenue, 43 profit) is twice the base three years earlier: 26% a year
    assert got["revenue_cagr_3y_pct"] == 25.99 and got["profit_cagr_3y_pct"] == 25.99 and got["dividend_yield_pct"] == 2.0
    other_basis = AnnualResult(ticker="X.NS", year_end=date(2023, 9, 30), consolidated=False, revenue=215.0, profit=21.5)
    assert "revenue_cagr_3y_pct" not in nse_metrics(_year(), 400.0, 860.0, other_basis)
    loss = AnnualResult(ticker="X.NS", year_end=date(2023, 9, 30), consolidated=True, revenue=215.0, profit=-5.0)
    assert nse_metrics(_year(), 400.0, 860.0, loss)["profit_cagr_3y_pct"] is None  # no growth rate from a loss
    assert nse_metrics(_year()[:3], 400.0, 860.0, None, dividend_ps=8.0) == {"dividend_yield_pct": 2.0}  # yield needs no quarters


@pytest.mark.asyncio
async def test_results_history_compares_each_quarter_with_a_year_before_on_one_basis(client, db_session):
    def q(end, revenue, profit, consolidated=True, **sheet):
        return QuarterlyResult(ticker="EXRES.NS", quarter_end=end, consolidated=consolidated, revenue=revenue, profit=profit, **sheet)
    db_session.add_all([
        q(date(2025, 3, 31), 900e7, 90e7, assets=5000e7, equity=2100e7, owners_equity=2000e7, borrowings=500e7, cash=300e7,
          operating_cash_flow=400e7, capex=150e7),  # the year end: its cash flow is the whole year
        q(date(2025, 6, 30), 1, 1, consolidated=False),  # an older standalone filing: left out
        q(date(2025, 9, 30), 1000e7, 100e7, assets=5200e7, equity=2200e7, borrowings=600e7, operating_cash_flow=180e7),
        q(date(2025, 12, 31), 1100e7, -50e7),
        q(date(2026, 9, 30), 1200e7, 150e7),
        AnnualResult(ticker="EXRES.NS", year_end=date(2024, 3, 31), consolidated=True, revenue=3000e7, profit=300e7),
        AnnualResult(ticker="EXRES.NS", year_end=date(2025, 3, 31), consolidated=True, revenue=3600e7, profit=270e7),
        AnnualResult(ticker="EXRES.NS", year_end=date(2026, 3, 31), consolidated=False, revenue=1.0, profit=1.0),  # other basis
        AnnualResult(ticker="EXRES.NS", year_end=date(2022, 3, 31), consolidated=True, revenue=None, profit=None),  # not found
    ])
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    body = (await client.get("/api/v1/stocks/exres.ns/results", headers=headers)).json()
    assert body["consolidated"] is True
    assert [x["quarter_end"] for x in body["quarters"]] == ["2025-03-31", "2025-09-30", "2025-12-31", "2026-09-30"]
    _, first, loss, latest = body["quarters"]
    assert (first["margin_pct"], first["revenue_yoy_pct"]) == (10.0, None)
    year, half = body["balance_sheets"]  # Jun and Dec quarters carry no balance sheet
    assert (year["period_end"], year["equity"], year["debt_to_equity"], year["free_cash_flow"], year["cash_flow_months"]) == (
        "2025-03-31", 2000e7, 0.25, 250e7, 12)
    assert (half["equity"], half["debt_to_equity"], half["free_cash_flow"], half["cash_flow_months"]) == (2200e7, 0.27, None, 6)
    assert loss["margin_pct"] == -4.5
    assert (latest["margin_pct"], latest["revenue_yoy_pct"], latest["profit_yoy_pct"]) == (12.5, 20.0, 50.0)
    assert [(y["year_end"], y["margin_pct"], y["revenue_yoy_pct"], y["profit_yoy_pct"]) for y in body["years"]] == [
        ("2024-03-31", 10.0, None, None), ("2025-03-31", 7.5, 20.0, -10.0)]
    assert (await client.get("/api/v1/stocks/AAPL/results", headers=headers)).status_code == 404
