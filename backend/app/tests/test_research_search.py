"""Tests for Stock Search and Research API endpoints."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.api.v1.research import search_stocks
from app.models.stock import Stock


@pytest.mark.asyncio
async def test_search_stocks_with_query():
    """Test stock search with ticker and name query."""
    mock_db = AsyncMock()
    mock_result = MagicMock()

    nvda = Stock(
        ticker="NVDA",
        name="NVIDIA Corporation",
        price=120.5,
        market_cap=3e12,
        risk_score=72.0,
        research_score=85.0,
    )
    mock_result.scalars.return_value.all.return_value = [nvda]
    mock_result.scalars.return_value.__iter__.return_value = iter([])  # no untracked directory hits
    mock_result.scalar_one.side_effect = [1, 0]  # tracked count, directory count
    mock_db.execute.return_value = mock_result

    current_user = {"id": "1", "email": "analyst@quantara.com"}

    resp = await search_stocks(
        current_user=current_user,
        db=mock_db,
        query="NVD",
    )

    assert resp.total_count == 1
    assert len(resp.stocks) == 1
    item = resp.stocks[0]
    assert item.ticker == "NVDA"
    assert item.name == "NVIDIA Corporation"
    assert item.price == "$120.50"
    assert item.risk == 72.0
    assert item.signal == "High"


@pytest.mark.asyncio
async def test_search_stocks_empty_results():
    """Test stock search when query has no matching stocks."""
    mock_db = AsyncMock()
    mock_result = MagicMock()
    mock_result.scalars.return_value.all.return_value = []
    mock_result.scalar_one.return_value = 0
    mock_db.execute.return_value = mock_result

    current_user = {"id": "1", "email": "analyst@quantara.com"}

    resp = await search_stocks(
        current_user=current_user,
        db=mock_db,
        query="XYZUNKNOWN",
    )

    assert resp.total_count == 0
    assert len(resp.stocks) == 0


@pytest.mark.asyncio
async def test_search_stocks_with_criteria_filters():
    """Test stock search with P/E, beta, and risk range criteria."""
    mock_db = AsyncMock()
    mock_result = MagicMock()

    aapl = Stock(
        ticker="AAPL",
        name="Apple Inc.",
        price=225.0,
        market_cap=3.4e12,
        risk_score=48.0,
        research_score=92.0,
        pe_ratio=32.0,
        beta=1.1,
    )
    mock_result.scalars.return_value.all.return_value = [aapl]
    mock_result.scalar_one.return_value = 1
    mock_db.execute.return_value = mock_result

    current_user = {"id": "1", "email": "analyst@quantara.com"}

    resp = await search_stocks(
        current_user=current_user,
        db=mock_db,
        query="Apple",
        pe_max=35.0,
        beta_max=1.5,
        risk_max=60.0,
    )

    assert resp.total_count == 1
    item = resp.stocks[0]
    assert item.ticker == "AAPL"
    assert item.signal == "Strong"


def test_price_and_market_cap_formatting_uses_listing_currency():
    from app.api.v1.research import format_market_cap, format_price

    assert format_price(189.42, "AAPL") == "$189.42"
    assert format_price(1215.4, "RELIANCE.NS") == "₹1,215.40"
    assert format_price(None, "AAPL") == "N/A"
    assert format_market_cap(2.94e12, "AAPL") == "$2.94T"
    assert format_market_cap(558.2e9, "INFY.BO") == "₹55,820 Cr"
    assert format_market_cap(3.74e12, "ITC.NS") == "₹3.74 L Cr"  # lakh crore
    assert format_market_cap(4.5e8, "SMALL.NS") == "₹45.0 Cr"
    assert format_market_cap(None, "AAPL") == "N/A"


@pytest.mark.asyncio
async def test_search_pagination(client, db_session):
    from app.models.stock import Stock

    db_session.add_all([Stock(ticker=t, name=t) for t in ["CCC", "AAA", "DDD", "BBB"]])
    await db_session.commit()
    login = await client.post(
        "/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"}
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    page = (await client.get("/api/v1/stocks/search?limit=2&offset=1", headers=headers)).json()
    assert [s["ticker"] for s in page["stocks"]] == ["BBB", "CCC"]
    assert page["total_count"] == 4
    assert (await client.get("/api/v1/stocks/search?limit=500", headers=headers)).status_code == 422


@pytest.mark.asyncio
async def test_price_history_endpoint(client, monkeypatch):
    from app.api.v1 import research

    calls = []

    def _fake(ticker, range_):
        calls.append((ticker, range_))
        return [research.PricePoint(date="2026-01-01", close=100.0),
                research.PricePoint(date="2026-02-01", close=125.0)]

    monkeypatch.setattr(research, "_download_history", _fake)
    monkeypatch.setattr(research, "_history_cache", {})
    login = await client.post(
        "/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"}
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    resp = (await client.get("/api/v1/stocks/aapl/history?range=6M", headers=headers)).json()
    assert resp["ticker"] == "AAPL" and resp["change_pct"] == 25.0 and len(resp["points"]) == 2
    await client.get("/api/v1/stocks/AAPL/history?range=6M", headers=headers)
    assert calls == [("AAPL", "6M")]  # second call served from cache

    assert (await client.get("/api/v1/stocks/AAPL/history?range=2D", headers=headers)).status_code == 422
    monkeypatch.setattr(research, "_download_history", lambda t, r: [])
    assert (await client.get("/api/v1/stocks/NOPE/history", headers=headers)).status_code == 404


def test_price_history_keeps_open_high_low_volume_for_candles(monkeypatch):
    import pandas as pd
    import yfinance

    idx = pd.to_datetime(["2026-01-01", "2026-01-02", "2026-01-05"])
    frame = pd.DataFrame({"Open": [1, float("nan"), 3], "High": [2, 3, 4], "Low": [0.5, 1, 2],
                          "Close": [1.5, 2, float("nan")], "Volume": [100, 200, 300]}, index=idx)
    monkeypatch.setattr(yfinance, "Ticker", lambda _t: SimpleNamespace(history=lambda **_: frame))

    from app.api.v1 import research

    points = research._download_history("X.NS", "1M")
    assert [p.model_dump() for p in points] == [
        {"date": "2026-01-01", "close": 1.5, "open": 1.0, "high": 2.0, "low": 0.5, "volume": 100.0},
        {"date": "2026-01-02", "close": 2.0, "open": None, "high": 3.0, "low": 1.0, "volume": 200.0},
    ]


def test_intraday_history_keeps_the_time_and_measures_from_the_first_open(monkeypatch):
    import pandas as pd
    import yfinance

    idx = pd.to_datetime(["2026-01-05 09:15", "2026-01-05 09:20"]).tz_localize("Asia/Kolkata")
    frame = pd.DataFrame({"Open": [100, 101], "High": [102, 103], "Low": [99, 100], "Close": [101, 104], "Volume": [10, 20]}, index=idx)
    monkeypatch.setattr(yfinance, "Ticker", lambda _t: SimpleNamespace(history=lambda **kw: frame if kw["interval"] == "5m" else None))

    from app.api.v1 import research

    points = research._download_history("X.NS", "1D")
    assert [p.date for p in points] == ["2026-01-05T09:15", "2026-01-05T09:20"]  # IST wall time, not UTC


@pytest.mark.asyncio
async def test_search_offers_shares_not_bonds_or_partly_paid_lines(client, db_session):
    from app.models.listed_security import ListedSecurity

    db_session.add_all([
        ListedSecurity(ticker="EXGOLD.NS", name="Example Gold Limited", exchange="NSE", isin="INE000X01011"),
        ListedSecurity(ticker="EXGOLDDVR.NS", name="Example Gold Limited (DVR)", exchange="NSE", isin="IN9000X01012"),
        ListedSecurity(ticker="EXGOLDPP.BO", name="Example Gold Limited (Partly Paid)", exchange="BSE", isin="IN9000X01020"),
        ListedSecurity(ticker="SGBEXGOLD.BO", name="Sovereign Gold Bond Example Gold", exchange="BSE", isin="IN0020990011"),
        ListedSecurity(ticker="EXGOLDETF.NS", name="Example Gold ETF", exchange="NSE", isin="INF000X01013", is_etf=True),
    ])
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    found = (await client.get("/api/v1/stocks/search?query=example gold", headers=headers)).json()
    assert sorted(s["ticker"] for s in found["stocks"]) == ["EXGOLD.NS", "EXGOLDDVR.NS", "EXGOLDETF.NS"]
    assert found["total_count"] == 3
    # a misspelling falls back to close names, still among shares only
    near = (await client.get("/api/v1/stocks/search?query=exampel gold", headers=headers)).json()
    assert not {"EXGOLDPP.BO", "SGBEXGOLD.BO"} & {s["ticker"] for s in near["stocks"]}
