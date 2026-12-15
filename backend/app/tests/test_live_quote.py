"""Live quotes: the latest price on demand, stored back, with an honest fallback."""

from datetime import UTC, datetime, timedelta

import pytest

from app.api.v1 import chat as chat_api
from app.models.stock import Stock
from app.services import live_quote as lq


@pytest.fixture(autouse=True)
def _fresh_cache():
    lq._cache.clear()


async def _headers(client):
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


@pytest.mark.asyncio
async def test_quote_is_live_and_updates_the_stored_price(client, db_session, monkeypatch):
    db_session.add(Stock(ticker="EXAMPLE.NS", name="Example Foods", price=100.0, previous_close=100.0))
    await db_session.commit()
    calls = []
    at = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=2)

    def bar(ticker):
        calls.append(ticker)
        return (103.0, at)
    monkeypatch.setattr(lq, "_latest_bar", bar)

    resp = await client.get("/api/v1/stocks/EXAMPLE.NS/quote", headers=await _headers(client))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["price"] == 103.0 and body["change_pct"] == 3.0 and body["live"] is True
    assert datetime.fromisoformat(body["as_of"]) == at and body["minutes_old"] in (2, 3)
    db_session.expire_all()
    assert (await db_session.get(Stock, "EXAMPLE.NS")).price == 103.0  # the rest of the app sees it too

    await client.get("/api/v1/stocks/EXAMPLE.NS/quote", headers=await _headers(client))
    assert calls == ["EXAMPLE.NS"]  # within 15 s: served from the cache, one Yahoo call


@pytest.mark.asyncio
async def test_without_a_fresh_quote_it_says_so(client, db_session, monkeypatch):
    db_session.add(Stock(ticker="EXAMPLE.NS", name="Example Foods", price=100.0, previous_close=98.0))
    await db_session.commit()
    monkeypatch.setattr(lq, "_latest_bar", lambda t: None)  # Yahoo down
    body = (await client.get("/api/v1/stocks/EXAMPLE.NS/quote", headers=await _headers(client))).json()
    assert body["live"] is False and body["price"] == 100.0 and body["change_pct"] == 2.04
    assert (await client.get("/api/v1/stocks/NOPE.NS/quote", headers=await _headers(client))).status_code == 404


@pytest.mark.asyncio
async def test_the_assistant_tool_gives_the_live_price(db_session, monkeypatch):
    db_session.add(Stock(ticker="EXAMPLE.NS", name="Example Foods", price=100.0, previous_close=100.0))
    await db_session.commit()
    monkeypatch.setattr(lq, "_latest_bar", lambda t: (101.5, datetime.now(UTC) - timedelta(minutes=1)))
    out = await chat_api._run_tool("live_price", {"ticker": "EXAMPLE.NS"}, {"id": "1"}, db_session, None, "t")
    assert out["price"] == 101.5 and out["live"] is True
    assert "live_price" in [t["function"]["name"] for t in chat_api.TOOLS]
    assert "quote field's own words" in chat_api.SYSTEM_PROMPT


@pytest.mark.asyncio
async def test_the_quote_wording_says_live_or_last_traded_in_ist(db_session, monkeypatch):
    now = datetime.now(UTC)
    traded_at = now.replace(hour=9, minute=59, second=0, microsecond=0) - timedelta(days=1)
    db_session.add(Stock(ticker="EXAMPLE.NS", price=100.0, previous_close=98.0))
    await db_session.commit()
    monkeypatch.setattr(lq, "_latest_bar", lambda t: (101.0, traded_at))
    old = await lq.live_quote(db_session, "EXAMPLE.NS")
    assert old["live"] is False and old["price"] == 101
    assert old["quote"] == f"last traded at 15:29 IST on {traded_at:%d %b}"
    saved = await db_session.get(Stock, "EXAMPLE.NS")
    assert saved.price_updated_at == traded_at.replace(tzinfo=None)

    for quote_at in (now + timedelta(minutes=1), traded_at - timedelta(days=1)):
        lq._cache.clear()
        monkeypatch.setattr(lq, "_latest_bar", lambda t, at=quote_at: (200, at))
        fallback = await lq.live_quote(db_session, "EXAMPLE.NS")
        assert fallback["price"] == 101 and fallback["as_of"] == traded_at.isoformat()
        assert fallback["live"] is False
