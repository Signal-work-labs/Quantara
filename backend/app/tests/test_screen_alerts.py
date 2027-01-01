"""Saved screens in the daily digest: stocks that joined or left a screen since the last digest."""

from datetime import date

import pytest
from redis.asyncio import Redis
from sqlalchemy import select

from app.core.clock import utcnow
from app.core.config import settings
from app.models.saved_screen import SavedScreen
from app.models.stock import Stock
from app.models.user import User
from app.services.screen_alerts import KEY, screen_section, search_params


def test_saved_filters_become_search_arguments_and_junk_is_dropped():
    params = search_params(
        {"roe_min": "15", "pe_min": "abc", "db": "x", "_pe": "30", "_beta": "2", "_market": "india",
         "_group": "industry:Power", "_formula": "roce > 10", "_signals": ""},
        "-roe",
    )
    assert params == {"roe_min": 15.0, "market": "india", "pe_max": 30.0, "industry": "Power",
                      "formula": "roce > 10", "sort": "-roe"}


@pytest.mark.asyncio
async def test_digest_lists_stocks_that_joined_or_left_a_screen(db_session):
    user = (await db_session.execute(select(User))).scalars().first()
    now = utcnow()
    hot = Stock(ticker="HOT.NS", name="Hot", price=100, rsi_14=78, price_updated_at=now)
    cold = Stock(ticker="COLD.NS", name="Cold", price=100, rsi_14=25, price_updated_at=now)
    screen = SavedScreen(user_id=user.id, name="Overbought", filters={"rsi_min": "70"}, sort="")
    empty = SavedScreen(user_id=user.id, name="Everything", filters={"_pe": "50"}, sort="")  # no data filter: skipped
    db_session.add_all([hot, cold, screen, empty])
    await db_session.commit()
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    keys = [KEY.format(screen.id), KEY.format(empty.id)]
    await redis.delete(*keys)
    try:
        assert await screen_section(db_session, redis, user.id, date(2030, 1, 7)) is None  # first run: the baseline
        hot.rsi_14, cold.rsi_14 = 50, 80
        await db_session.commit()
        day2 = date(2030, 1, 8)
        text = await screen_section(db_session, redis, user.id, day2)
        assert text is not None and text.endswith("• Overbought: new: Cold; no longer: Hot")
        assert await screen_section(db_session, redis, user.id, day2) == text  # a retried digest says the same
        assert await screen_section(db_session, redis, user.id, date(2030, 1, 9)) is None  # nothing changed since
        assert not await redis.exists(KEY.format(empty.id))
    finally:
        await redis.delete(*keys)
        await redis.aclose()
