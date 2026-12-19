"""Previous close from NSE's official bhavcopy when Yahoo's daily history skips a day."""

from datetime import UTC, date, datetime, timedelta

import httpx
import pytest

from app.services import nse_closes

BHAV = """SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE
EXLABS, EQ, 09-Dec-2026, 1603.00, 1605, 1640, 1600, 1629, 1629.00, 1620
EXSME, SM, 09-Dec-2026, 50.00, 50, 51, 49, 50.5, 50.50, 50
EXSPLIT, EQ, 09-Dec-2026, 680.00, 680, 700, 670, 691, 691.90, 690
EXCIRCUIT, EQ, 09-Dec-2026, 30.00, 30, 36, 30, 36, 36.00, 35
EXREIT, RR, 09-Dec-2026, 108.00, 108, 109, 107, 108.1, 108.10, 108
EXBOND, N1, 09-Dec-2026, 100.00, 100, 100, 100, 100, 100.00, 100
"""
# Wednesday 10 Dec 2026, 12:30 IST (07:00 UTC), and the same day before the open
IN_SESSION = datetime(2026, 12, 10, 7, 0, tzinfo=UTC)
BEFORE_OPEN = datetime(2026, 12, 10, 3, 0, tzinfo=UTC)


def test_parse_keeps_equity_series_only():
    assert nse_closes.parse_bhavcopy(BHAV) == {
        "EXLABS.NS": (1629.0, 1603.0), "EXSME.NS": (50.5, 50.0), "EXSPLIT.NS": (691.9, 680.0),
        "EXCIRCUIT.NS": (36.0, 30.0), "EXREIT.NS": (108.1, 108.0)}


@pytest.mark.asyncio
async def test_official_close_replaces_yahoos_once_the_session_begins(monkeypatch):
    async def session(day):
        assert day == date(2026, 12, 10)
        return date(2026, 12, 9), nse_closes.parse_bhavcopy(BHAV)

    monkeypatch.setattr(nse_closes, "session_before", session)
    yahoo = {"EXLABS.NS": 1603.0, "EXSPLIT.NS": 138.38, "EXSME.NS": None, "AAPL": 200.0, "GONE.NS": 10.0,
             "EXCIRCUIT.NS": 30.0}
    fixed = await nse_closes.fix_previous_closes(yahoo, IN_SESSION)
    assert fixed["EXLABS.NS"] == 1629.0  # Yahoo had skipped 9 Dec and given 8 Dec's close
    assert fixed["EXSME.NS"] == 50.5
    assert fixed["EXSPLIT.NS"] == 138.38  # a 1:5 split goes ex today: Yahoo's adjusted close stays
    assert fixed["AAPL"] == 200.0 and fixed["GONE.NS"] == 10.0
    assert fixed["EXCIRCUIT.NS"] == 36.0  # a 20% move Yahoo skipped (its close is NSE's day-before one), not a split
    assert await nse_closes.fix_previous_closes(yahoo, BEFORE_OPEN) == yahoo  # Yahoo's last bar is still yesterday's


@pytest.mark.asyncio
async def test_closes_before_skips_holidays_but_never_a_failed_day(monkeypatch):
    asked: list[str] = []
    answers = {"09122026": (404, ""), "08122026": (200, BHAV)}

    async def get(self, request):
        url = str(request.url)
        day = url.rsplit("_", 1)[1].removesuffix(".csv")
        asked.append(day)
        status, text = answers.get(day, (500, ""))
        return httpx.Response(status, text=text)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", get)
    nse_closes._cache.clear()
    assert (await nse_closes.closes_before(date(2026, 12, 10)))["EXLABS.NS"] == 1629.0
    assert asked == ["09122026", "08122026"]
    assert await nse_closes.closes_before(date(2026, 12, 10)) and len(asked) == 2  # cached

    answers["09122026"] = (403, "")
    nse_closes._cache.clear()
    assert await nse_closes.closes_before(date(2026, 12, 10)) == {}  # refused: don't use 8 Dec's closes instead
    nse_closes._cache.clear()


@pytest.mark.asyncio
async def test_stocks_yahoo_cannot_price_get_the_newest_nse_close(monkeypatch):
    asked: list[str] = []
    answers = {"10122026": (404, ""), "09122026": (200, BHAV)}  # 10 Dec's file isn't out yet

    async def get(self, request):
        url = str(request.url)
        day = url.rsplit("_", 1)[1].removesuffix(".csv")
        asked.append(day)
        status, text = answers.get(day, (500, ""))
        return httpx.Response(status, text=text)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", get)
    nse_closes._cache.clear()
    eod = await nse_closes.missing_prices(["EXSME.NS", "NOFILE.NS", "AAPL"], IN_SESSION)
    assert eod == {"EXSME.NS": (50.5, 50.0, datetime(2026, 12, 9, 10, 0))}  # 15:30 IST on 9 Dec
    assert await nse_closes.missing_prices(["AAPL"], IN_SESSION) == {}  # nothing on NSE: no download
    assert asked == ["10122026", "09122026"]

    await nse_closes.missing_prices(["EXSME.NS"], IN_SESSION)
    assert len(asked) == 2  # cached for now
    answers["10122026"] = (200, BHAV.replace("09-Dec", "10-Dec").replace("50.50, 50", "52.00, 52"))
    monkeypatch.setattr(nse_closes, "RECHECK_SECONDS", 0)  # an hour later: the evening file is out
    eod = await nse_closes.missing_prices(["EXSME.NS"], IN_SESSION + timedelta(hours=1))
    assert eod["EXSME.NS"][0] == 52.0 and eod["EXSME.NS"][2] == datetime(2026, 12, 10, 10, 0)

async def test_closes_rejects_an_oversized_archive_without_falling_back(monkeypatch):
    nse_closes._cache.clear()
    monkeypatch.setattr(nse_closes, "MAX_BHAVCOPY_BYTES", 6)
    requested = []

    class SyntheticBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"SYMBOL"
            yield b",SERIES"

    async def get(self, request):
        requested.append(request.url)
        return httpx.Response(200, stream=SyntheticBody())

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", get)
    assert await nse_closes.closes_before(date(2026, 12, 18)) == {}
    assert len(requested) == 1
