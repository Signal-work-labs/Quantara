"""NSE trading holidays: loaded from NSE's own list, and market hours, closes and staleness respect them."""

from datetime import UTC, date, datetime

import pytest

from app.core import market_hours
from app.core.market_hours import nse_open, quote_cutoffs, trading_day
from app.services import nse_market

# NSE's holiday master, trimmed: Christmas 2026 fell on a Friday
MASTER = {"CM": [
    {"tradingDate": "25-Dec-2026", "weekDay": "Friday", "description": "Christmas"},
    {"tradingDate": "15-Feb-2026", "weekDay": "Sunday", "description": "Mahashivratri"},
    {"tradingDate": "not a date"},
], "FO": [{"tradingDate": "01-Jan-2030"}]}


def test_holidays_parse_the_equity_list_only():
    assert nse_market.parse_holidays(MASTER) == {date(2026, 12, 25), date(2026, 2, 15)}
    assert nse_market.parse_holidays(None) == set()


@pytest.mark.asyncio
async def test_a_holiday_is_not_a_trading_day_and_a_failed_read_keeps_the_last_list(monkeypatch):
    async def master(path, ttl):
        return MASTER

    monkeypatch.setattr(nse_market, "nse_json", master)
    assert await nse_market.refresh_holidays()
    christmas_noon = datetime(2026, 12, 25, 6, 30, tzinfo=UTC)  # 12:00 IST on a Friday
    assert not trading_day(date(2026, 12, 25)) and not nse_open(christmas_noon)
    assert trading_day(date(2026, 12, 24)) and nse_open(datetime(2026, 12, 24, 6, 30, tzinfo=UTC))
    # On the holiday the latest prices are Thursday's close: that's current, not stale
    assert quote_cutoffs(christmas_noon)[0] == datetime(2026, 12, 24, 9, 30)  # 15:00 IST Thursday, naive UTC
    # Monday after: Friday was the holiday, so before the open the last session is still Thursday
    assert quote_cutoffs(datetime(2026, 12, 28, 2, 0, tzinfo=UTC))[0] == datetime(2026, 12, 24, 9, 30)

    async def down(path, ttl):
        return None

    monkeypatch.setattr(nse_market, "nse_json", down)
    assert not await nse_market.refresh_holidays()
    assert date(2026, 12, 25) in market_hours._holidays  # NSE refusing doesn't forget the holidays


def test_market_session_names_the_state_and_the_session_today_belongs_to(monkeypatch):
    monkeypatch.setattr(market_hours, "_holidays", frozenset({date(2026, 12, 25)}))
    at = lambda d, hh, mm: datetime(2026, 12, d, hh, mm, tzinfo=UTC)  # noqa: E731  UTC; IST is +5:30
    assert market_hours.market_session(at(24, 3, 30)) == ("pre_open", date(2026, 12, 23))  # 09:00 IST
    assert market_hours.market_session(at(24, 5, 0)) == ("open", date(2026, 12, 24))
    assert market_hours.market_session(at(24, 12, 0)) == ("closed", date(2026, 12, 24))  # 17:30 IST
    assert market_hours.market_session(at(25, 8, 0)) == ("holiday", date(2026, 12, 24))  # Christmas
    assert market_hours.market_session(at(26, 8, 0)) == ("weekend", date(2026, 12, 24))
    assert market_hours.market_session(at(28, 3, 0)) == ("pre_open", date(2026, 12, 24))  # Monday before the open
