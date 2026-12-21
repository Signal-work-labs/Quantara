"""Tests for the scheduled price refresh."""

from datetime import UTC, datetime, timedelta

import pandas as pd
import pytest
from sqlalchemy import select

from app.api.v1.research import to_search_item
from app.core.clock import utcnow
from app.models.stock import Stock
from app.services import nse_closes, price_service


@pytest.fixture(autouse=True)
def no_nse_files(monkeypatch):
    """No NSE downloads unless a test hands in its own bhavcopy."""
    async def none(day):
        return None, {}

    monkeypatch.setattr(nse_closes, "session_before", none)


@pytest.mark.asyncio
async def test_refresh_updates_quotes_and_keeps_missing(db_session, monkeypatch):
    db_session.add_all([
        Stock(ticker="AAPL", name="Apple", price=100.0),
        Stock(ticker="GONE", name="Delisted", price=5.0),
    ])
    await db_session.commit()

    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {"AAPL": (110.0, 100.0, price_service.utcnow())})
    assert await price_service.refresh_prices(db_session) == 1

    aapl = (await db_session.execute(select(Stock).where(Stock.ticker == "AAPL"))).scalar_one()
    gone = (await db_session.execute(select(Stock).where(Stock.ticker == "GONE"))).scalar_one()
    assert (aapl.price, aapl.previous_close) == (110.0, 100.0)
    assert aapl.price_updated_at is not None
    assert gone.price == 5.0 and gone.price_updated_at is None  # no quote: untouched

    item = to_search_item(aapl)
    assert item.change_pct == 10.0
    assert item.price == "$110.00"


@pytest.mark.asyncio
async def test_refresh_survives_download_failure(db_session, monkeypatch):
    db_session.add(Stock(ticker="AAPL", name="Apple", price=100.0))
    await db_session.commit()

    def _boom(tickers):
        raise ConnectionError("yahoo down")

    monkeypatch.setattr(price_service, "fetch_quotes", _boom)
    assert await price_service.refresh_prices(db_session) == 0
    aapl = (await db_session.execute(select(Stock))).scalar_one()
    assert aapl.price == 100.0

    # Yahoo gave nothing: page refreshes stop asking it (they'd queue on the download lock) and use NSE's closes
    asked = []
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: asked.append(tickers) or {})
    assert price_service.yahoo_quiet()
    assert await price_service.refresh_prices(db_session, ["AAPL"]) == 0
    assert asked == []
    monkeypatch.setattr(price_service, "_yahoo_quiet_until", utcnow() - timedelta(seconds=1))
    await price_service.refresh_prices(db_session, ["AAPL"])
    assert asked == [["AAPL"]]  # once it has passed, Yahoo is asked again

    # The all-stocks pass is downloading: a page's refresh doesn't queue behind it
    price_service._download_lock.acquire()
    try:
        await price_service.refresh_prices(db_session, ["AAPL"])
    finally:
        price_service._download_lock.release()
    assert asked == [["AAPL"]]


def test_fetch_quotes_parses_batched_download(monkeypatch):
    monkeypatch.setattr(price_service, "utcnow", lambda: datetime(2026, 10, 22))
    idx = pd.date_range("2026-10-19", periods=3)
    frame = pd.DataFrame({"AAPL": [1.0, 2.0, 3.0], "NODATA": [None, None, None], "X-RE.NS": [0.0, 0.0, 0.0]}, index=idx)
    monkeypatch.setattr(price_service.yf, "download", lambda *a, **k: {"Close": frame})

    assert price_service.fetch_quotes(["AAPL", "NODATA", "MISSING", "X-RE.NS"]) == {"AAPL": (3.0, 2.0, datetime(2026, 10, 21, 20))}


@pytest.mark.asyncio
async def test_refresh_fundamentals_maps_sector_and_keeps_known_values(db_session, monkeypatch):

    db_session.add_all([
        Stock(ticker="TMCV.NS", name="TMCV.NS", pe_ratio=16.0, dividend_yield_pct=175.0, profit_margin_pct=12.0),
        Stock(ticker="AAPL", name="Apple", fundamentals_updated_at=utcnow()),  # fresh
    ])
    await db_session.commit()
    calls: list[str] = []

    def _fake(ticker):
        calls.append(ticker)
        return {"name": "Tata Motors Limited", "sector": "Consumer Discretionary",
                "market_cap": 1.46e12, "pe_ratio": None, "beta": 0.84,
                "dividend_yield_pct": 175.2, "profit_margin_pct": 15474338.0}

    monkeypatch.setattr(price_service, "fetch_fundamentals", _fake)
    assert await price_service.refresh_fundamentals(db_session) == 1
    assert calls == ["TMCV.NS"]  # fresh rows are skipped

    tm = (await db_session.execute(select(Stock).where(Stock.ticker == "TMCV.NS"))).scalar_one()
    assert (tm.name, tm.market_cap, tm.beta) == ("Tata Motors Limited", 1.46e12, 0.84)
    assert tm.pe_ratio == 16.0  # missing P/E never erases a known one
    # Yahoo's impossible values are dropped, and clear the junk one stored before
    assert (tm.dividend_yield_pct, tm.profit_margin_pct) == (None, None)
    assert tm.fundamentals_updated_at is not None


def test_fetch_fundamentals_maps_yahoo_sector(monkeypatch):
    class _T:
        info = {"longName": "Tata Motors Limited", "sector": "Consumer Cyclical", "marketCap": 1.0}

    monkeypatch.setattr(price_service.yf, "Ticker", lambda t: _T())
    assert price_service.fetch_fundamentals("TMCV.NS")["sector"] == "Consumer Discretionary"


@pytest.mark.asyncio
async def test_unrated_stocks_get_a_real_risk_score(db_session, monkeypatch):
    db_session.add_all([Stock(ticker="AAPL", name="Apple"), Stock(ticker="NOHIST", name="No history")])
    await db_session.commit()
    assert to_search_item(await db_session.get(Stock, "AAPL")).risk is None
    assert to_search_item(await db_session.get(Stock, "AAPL")).signal == "Unrated"

    from app.providers.yahoo import YahooFinanceProvider

    real = YahooFinanceProvider.get_historical_data

    async def history(self, ticker, **kw):
        return pd.DataFrame() if ticker == "NOHIST" else await real(self, ticker, **kw)

    monkeypatch.setattr(YahooFinanceProvider, "get_historical_data", history)
    assert await price_service.score_unrated_stocks(db_session) == 1

    aapl = await db_session.get(Stock, "AAPL")
    nohist = await db_session.get(Stock, "NOHIST")
    assert aapl.risk_score is not None and 0 <= aapl.risk_score <= 100
    assert nohist.risk_score is None  # defaults alone never become a score


def test_fetch_fundamentals_normalises_screening_units(monkeypatch):
    class _T:
        info = {"longName": "Tata Consultancy Services Limited", "marketCap": 9e12, "returnOnEquity": 0.4557,
                "debtToEquity": 9.83, "revenueGrowth": 0.112, "profitMargins": 0.1822, "dividendYield": 1.94,
                "52WeekChange": -0.174, "trailingPE": "Infinity"}

    monkeypatch.setattr(price_service.yf, "Ticker", lambda t: _T())
    data = price_service.fetch_fundamentals("TCS.NS")
    assert (data["roe_pct"], data["debt_to_equity"], data["revenue_growth_pct"]) == (45.57, 0.1, 11.2)
    assert (data["profit_margin_pct"], data["dividend_yield_pct"], data["return_1y_pct"]) == (18.22, 1.94, -17.4)
    assert data["pe_ratio"] is None  # "Infinity" would fail the whole row's update


@pytest.mark.asyncio
async def test_prices_download_in_batches_and_one_failed_batch_keeps_the_rest(db_session, monkeypatch):
    db_session.add_all([Stock(ticker=f"S{i}.NS", name=f"S{i}") for i in range(5)])
    await db_session.commit()
    batches: list[list[str]] = []

    def fetch(tickers):
        batches.append(tickers)
        if len(batches) == 2:
            raise ConnectionError("throttled")
        return dict.fromkeys(tickers, (10.0, 9.0, price_service.utcnow()))

    monkeypatch.setattr(price_service, "fetch_quotes", fetch)
    monkeypatch.setattr(price_service, "PRICE_BATCH", 2)
    monkeypatch.setattr(price_service, "PRICE_BATCH_PAUSE_SECONDS", 0)
    assert await price_service.refresh_prices(db_session) == 3  # batches of 2, 2, 1; the second failed
    assert [len(b) for b in batches] == [2, 2, 1]


@pytest.mark.asyncio
async def test_fundamentals_refresh_is_capped_and_never_fetched_go_first(db_session, monkeypatch):
    from datetime import timedelta

    old = utcnow() - timedelta(days=3)
    db_session.add_all([Stock(ticker="OLD.NS", name="Old", fundamentals_updated_at=old),
                        Stock(ticker="NEW1.NS", name="New1"), Stock(ticker="NEW2.NS", name="New2")])
    await db_session.commit()
    calls: list[str] = []
    monkeypatch.setattr(price_service, "fetch_fundamentals", lambda t: calls.append(t) or {"name": t})
    assert await price_service.refresh_fundamentals(db_session, limit=2) == 2
    assert sorted(calls) == ["NEW1.NS", "NEW2.NS"]


@pytest.mark.asyncio
async def test_stocks_yahoo_has_nothing_for_wait_a_day_instead_of_blocking_the_queue(db_session, monkeypatch):
    from datetime import timedelta

    db_session.add_all([Stock(ticker="EMPTY.NS", name="Empty"),
                        Stock(ticker="HELD.NS", name="Held", fundamentals_updated_at=utcnow() - timedelta(days=3))])
    await db_session.commit()
    calls: list[str] = []
    monkeypatch.setattr(price_service, "fetch_fundamentals", lambda t: calls.append(t) or (None if t == "EMPTY.NS" else {"name": t}))
    assert await price_service.refresh_fundamentals(db_session, limit=1) == 0  # EMPTY.NS first: nothing found
    assert await price_service.refresh_fundamentals(db_session, limit=1) == 1  # then the stale one, not EMPTY.NS again
    assert calls == ["EMPTY.NS", "HELD.NS"]


@pytest.mark.asyncio
async def test_a_hung_yahoo_call_is_abandoned_and_the_pass_carries_on(db_session, monkeypatch):
    import threading

    db_session.add_all([Stock(ticker=f"S{i}.NS", name=f"S{i}") for i in range(4)])
    await db_session.commit()
    release = threading.Event()  # lets the hung thread finish when the test ends

    def fetch(tickers):
        if tickers[0] == "S0.NS":
            release.wait(5)  # the first batch never answers in time
        return dict.fromkeys(tickers, (10.0, 9.0, price_service.utcnow()))

    monkeypatch.setattr(price_service, "fetch_quotes", fetch)
    monkeypatch.setattr(price_service, "PRICE_BATCH", 2)
    monkeypatch.setattr(price_service, "PRICE_BATCH_PAUSE_SECONDS", 0)
    monkeypatch.setattr(price_service, "YAHOO_CALL_TIMEOUT_SECONDS", 0.1)
    try:
        assert await price_service.refresh_prices(db_session) == 2  # the second batch still lands
    finally:
        release.set()


@pytest.mark.asyncio
async def test_a_stock_without_a_price_for_a_week_is_only_asked_about_on_sundays(db_session, monkeypatch):
    from datetime import datetime, timedelta

    wednesday, sunday = datetime(2030, 1, 9, 10), datetime(2030, 1, 13, 10)
    month_ago = wednesday - timedelta(days=30)
    db_session.add_all([
        Stock(ticker="LIVE", name="Live", price=10.0, price_updated_at=wednesday - timedelta(hours=1), created_at=month_ago),
        Stock(ticker="DEAD", name="Delisted", price=5.0, price_updated_at=wednesday - timedelta(days=10), created_at=month_ago),
        Stock(ticker="NEVER", name="Never priced", created_at=month_ago),
        Stock(ticker="NEW", name="Just added", created_at=wednesday - timedelta(hours=2)),
    ])
    await db_session.commit()
    asked: list[list[str]] = []
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: asked.append(sorted(tickers)) or {})
    monkeypatch.setattr(price_service, "yahoo_quiet", lambda: False)  # this is about who's asked, not refusals

    monkeypatch.setattr(price_service, "utcnow", lambda: wednesday)
    await price_service.refresh_prices(db_session)
    await price_service.refresh_prices(db_session, ["DEAD"])  # named (a portfolio holds it): always tried
    monkeypatch.setattr(price_service, "utcnow", lambda: sunday)
    await price_service.refresh_prices(db_session)
    assert asked == [["LIVE", "NEW"], ["DEAD"], ["DEAD", "LIVE", "NEVER", "NEW"]]


def test_yahoo_downloads_run_one_at_a_time(monkeypatch):
    """yf.download clears a module-wide results dict on each call, so overlapping calls lose each other's data."""
    import threading
    import time

    running, overlapped = [0], []

    def download(tickers, **kwargs):
        running[0] += 1
        overlapped.append(running[0] > 1)
        time.sleep(0.05)
        running[0] -= 1
        return tickers

    monkeypatch.setattr(price_service.yf, "download", download)
    threads = [threading.Thread(target=price_service.yf_download, args=([f"T{i}.NS"],)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert overlapped == [False] * 4


@pytest.mark.asyncio
async def test_fundamentals_pass_stops_when_yahoo_rate_limits(db_session, monkeypatch):
    from yfinance.exceptions import YFRateLimitError

    db_session.add_all([Stock(ticker=f"RL{i}.NS", name=f"RL{i}") for i in range(4)])
    await db_session.commit()
    calls: list[str] = []

    def fetch(t):
        calls.append(t)
        if len(calls) == 2:
            raise YFRateLimitError()
        return {"name": t}

    monkeypatch.setattr(price_service, "fetch_fundamentals", fetch)
    assert await price_service.refresh_fundamentals(db_session, limit=4) == 1
    assert len(calls) == 2  # no third or fourth request once Yahoo said stop


@pytest.mark.asyncio
async def test_market_hours_passes_leave_per_stock_yahoo_work_for_later(db_session, monkeypatch):
    import app.core.market_hours as market_hours
    from app.services import fund_holdings, fund_returns, mutual_funds, statements, verdict_tracking

    ran: list[str] = []

    def stub(name):
        async def run(db, *args, **kwargs):
            ran.append(name)
        return run

    for module, name in ((price_service, "refresh_prices"), (mutual_funds, "refresh_funds"),
                         (fund_holdings, "refresh_fund_holdings"), (fund_returns, "refresh_fund_returns"),
                         (price_service, "refresh_fundamentals"), (price_service, "refresh_technicals"),
                         (price_service, "score_unrated_stocks"), (statements, "refresh_statements"),
                         (verdict_tracking, "snapshot_verdicts")):
        monkeypatch.setattr(module, name, stub(name))

    monkeypatch.setattr(market_hours, "nse_open", lambda now=None: True)
    await price_service.refresh_pass(db_session)
    assert "refresh_prices" in ran and "refresh_fundamentals" not in ran and "refresh_statements" not in ran

    ran.clear()
    monkeypatch.setattr(market_hours, "nse_open", lambda now=None: False)
    await price_service.refresh_pass(db_session)
    assert {"refresh_fundamentals", "refresh_technicals", "score_unrated_stocks", "refresh_statements"} <= set(ran)


@pytest.mark.asyncio
async def test_sme_stocks_yahoo_lacks_are_priced_from_nse_without_overwriting_fresher_prices(db_session, monkeypatch):
    from datetime import timedelta

    fresh = utcnow()
    db_session.add_all([
        Stock(ticker="EXSME.NS", name="Example SME"),  # Yahoo has never priced it
        Stock(ticker="LIVE.NS", name="Live", price=101.0, price_updated_at=fresh),  # its Yahoo batch failed this pass
        Stock(ticker="BIG.NS", name="Big"),
    ])
    await db_session.commit()
    session_end = fresh - timedelta(hours=20)

    async def bhav(day):
        return session_end.date(), {"EXSME.NS": (50.5, 50.0), "LIVE.NS": (99.0, 98.0), "BIG.NS": (1.0, 1.0)}

    monkeypatch.setattr(nse_closes, "session_before", bhav)
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {"BIG.NS": (200.0, 190.0, price_service.utcnow())})
    assert await price_service.refresh_prices(db_session) == 2
    db_session.expire_all()
    got = {s.ticker: s for s in (await db_session.execute(select(Stock))).scalars()}
    assert (got["EXSME.NS"].price, got["EXSME.NS"].previous_close) == (50.5, 50.0)
    assert got["EXSME.NS"].price_updated_at.date() == session_end.date()  # dated to NSE's session, not now
    assert got["LIVE.NS"].price == 101.0  # fresher than NSE's file: kept
    assert got["BIG.NS"].price == 200.0  # Yahoo's live price wins


@pytest.mark.asyncio
async def test_stale_yahoo_quote_cannot_overwrite_or_alert(db_session, monkeypatch):
    now = utcnow()
    earlier = now - timedelta(days=1)
    stored = Stock(ticker="AAPL", name="Apple", price=200.0, price_updated_at=now)
    db_session.add(stored)
    await db_session.commit()
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {"AAPL": (100.0, 190.0, earlier)})
    notified = []

    async def alerts(_db, prices, _now):
        notified.extend(prices)
        return []

    monkeypatch.setattr(price_service, "_trigger_price_alerts", alerts)
    assert await price_service.refresh_prices(db_session) == 0
    await db_session.refresh(stored)
    assert stored.price == 200.0 and not notified
    from app.services import live_quote

    async def stale(_ticker):
        return 100.0, earlier.replace(tzinfo=UTC)

    monkeypatch.setattr(live_quote, "latest_price", stale)
    result = await live_quote.live_quote(db_session, "AAPL")
    assert result["price"] == 200.0 and result["live"] is False
    assert result["as_of"] == now.replace(tzinfo=UTC).isoformat()


class _Session:
    """Stands in for yfinance's per-process cookie/crumb holder: broken until its crumb is cleared."""
    import threading

    _cookie_lock = threading.Lock()

    def __init__(self, state):
        self.state = state

    def __setattr__(self, name, value):
        if name == "_crumb":
            self.state["resets"] += 1
        object.__setattr__(self, name, value)


async def _empty_run_pass(db_session, monkeypatch, *, broken: bool, heals: bool):
    import yfinance.data

    db_session.add_all([Stock(ticker=f"E{i:02}.NS", name=f"E{i}") for i in range(15)])
    await db_session.commit()
    state = {"resets": 0}
    monkeypatch.setattr(yfinance.data, "YfData", lambda: _Session(state))

    def fetch(t):
        if broken and not (heals and state["resets"]):
            return None  # every lookup empty, the probe's too
        return {"name": t} if t == price_service.PROBE_TICKER or (broken and heals) else None

    monkeypatch.setattr(price_service, "fetch_fundamentals", fetch)
    updated = await price_service.refresh_fundamentals(db_session, limit=15)
    stamped = (await db_session.execute(select(Stock.ticker).where(Stock.fundamentals_updated_at.is_not(None)))).scalars().all()
    return updated, sorted(stamped), state["resets"]


@pytest.mark.asyncio
async def test_a_rejected_yahoo_session_is_reset_and_its_empty_answers_are_asked_again(db_session, monkeypatch):
    updated, stamped, resets = await _empty_run_pass(db_session, monkeypatch, broken=True, heals=True)
    assert resets == 1 and updated == 5
    assert stamped == [f"E{i:02}.NS" for i in range(10, 15)]  # the first 10 got empty dicts from the broken session


@pytest.mark.asyncio
async def test_stocks_yahoo_truly_lacks_are_stamped_without_a_reset(db_session, monkeypatch):
    updated, stamped, resets = await _empty_run_pass(db_session, monkeypatch, broken=False, heals=False)
    assert (updated, len(stamped), resets) == (0, 15, 0)


@pytest.mark.asyncio
async def test_the_pass_stops_when_yahoo_still_refuses_after_a_reset(db_session, monkeypatch):
    updated, stamped, resets = await _empty_run_pass(db_session, monkeypatch, broken=True, heals=False)
    assert (updated, stamped, resets) == (0, [], 1)
