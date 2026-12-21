"""Minute-by-minute prices for held and watched stocks in market hours."""

import asyncio
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select

from app.core.clock import utcnow
from app.core.market_hours import nse_open
from app.models.price_alert import PriceAlert
from app.models.stock import Stock
from app.models.user import User
from app.models.watchlist import WatchlistItem
from app.services import live_prices, yahoo_market


def test_nse_hours():
    ist = lambda d, h, m: datetime(2026, 12, d, h, m, tzinfo=UTC) - timedelta(hours=5, minutes=30)  # noqa: E731
    assert nse_open(ist(4, 9, 15)) and nse_open(ist(4, 15, 30))  # Friday, open and close
    assert not nse_open(ist(4, 9, 14)) and not nse_open(ist(4, 15, 31))
    assert not nse_open(ist(5, 11, 0))  # Saturday


def test_latest_minute_reads_the_last_trade_and_its_time():
    entry = {"timestamp": [1_800_000_000, 1_800_000_060, 1_800_000_120], "close": [100.0, 101.5, None], "chartPreviousClose": 99.0}
    price, prev, at = live_prices.latest_minute(entry)
    assert price == 101.5 and prev == 99.0 and at == datetime.fromtimestamp(1_800_000_060, UTC).replace(tzinfo=None)
    assert live_prices.latest_minute({"timestamp": [1], "close": [None]}) is None


@pytest.mark.asyncio
async def test_live_pass_prices_watched_stocks_fires_alerts_and_measures_the_lag(db_session, monkeypatch):
    user = (await db_session.execute(select(User).limit(1))).scalar_one_or_none()
    if user is None:
        user = User(email="live@example.com", hashed_password="x")
        db_session.add(user)
        await db_session.flush()
    now = utcnow()
    db_session.add_all([
        Stock(ticker="WATCH.NS", name="Watched", price=100, previous_close=99, price_updated_at=now - timedelta(minutes=10)),
        Stock(ticker="AHEAD.NS", name="Ahead", price=50, previous_close=50, price_updated_at=now),  # the full pass is newer
        Stock(ticker="IDLE.NS", name="Nobody watches this", price=10, price_updated_at=now - timedelta(minutes=10)),
    ])
    await db_session.flush()
    db_session.add_all([
        WatchlistItem(user_id=user.id, ticker="WATCH.NS"), WatchlistItem(user_id=user.id, ticker="AHEAD.NS"),
        PriceAlert(user_id=user.id, ticker="WATCH.NS", direction="above", target_price=105),
    ])
    await db_session.commit()
    traded = now - timedelta(seconds=90)
    asked = []

    async def spark(symbols, range_="1y", interval="1d"):
        asked.append((sorted(symbols), range_, interval))
        bar = lambda price, when: {"timestamp": [int(when.replace(tzinfo=UTC).timestamp())], "close": [price], "chartPreviousClose": 99.0}  # noqa: E731
        return {"WATCH.NS": bar(106.0, traded), "AHEAD.NS": bar(51.0, now - timedelta(minutes=5))}

    async def no_slack(text, user_id=None):
        return None

    monkeypatch.setattr(yahoo_market, "_spark", spark)
    monkeypatch.setattr("app.services.notify.notify_slack", no_slack)
    assert await live_prices.refresh_live(db_session) == 1
    assert asked == [(["AHEAD.NS", "WATCH.NS"], "1d", "1m")]  # only held, watched or alerted stocks

    watched = await db_session.get(Stock, "WATCH.NS")
    assert watched.price == 106.0 and abs((watched.price_updated_at - traded.replace(tzinfo=None)).total_seconds()) < 1
    assert (await db_session.get(Stock, "AHEAD.NS")).price == 50  # an older Yahoo bar doesn't overwrite a newer price
    alert = (await db_session.execute(select(PriceAlert))).scalar_one()
    assert alert.triggered_price == 106.0
    assert await live_prices.refresh_live(db_session) == 0  # duplicate source bars do not write or alert again
    assert 60 <= live_prices.last_lag["median_seconds"] <= 400 and live_prices.last_lag["stocks"] == 2


@pytest.mark.asyncio
async def test_live_loop_backs_off_while_yahoo_refuses_and_resets_after(monkeypatch):
    import app.core.database as database

    refusal = httpx.HTTPStatusError("429", request=httpx.Request("GET", "https://x"), response=httpx.Response(429))
    outcomes = [refusal, refusal, refusal, refusal, None, RuntimeError("other")]
    waits: list[float] = []

    async def fake_run(_lock, _job):
        outcome = outcomes.pop(0)
        if outcome:
            raise outcome

    async def fake_sleep(seconds):
        waits.append(seconds)
        if not outcomes:
            raise asyncio.CancelledError

    monkeypatch.setattr(database, "run_exclusive", fake_run)
    monkeypatch.setattr(live_prices, "nse_open", lambda: True)
    monkeypatch.setattr(live_prices, "sleep_wall", fake_sleep)
    with pytest.raises(asyncio.CancelledError):
        await live_prices.run_periodic_live_prices()
    assert waits == [15 * 60, 30 * 60, 60 * 60, 60 * 60, 60, 60]
    from app.services.price_service import yahoo_quiet

    assert yahoo_quiet()  # the 429s silenced page refreshes too, for as long as the job waits
