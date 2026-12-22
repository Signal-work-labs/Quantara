from datetime import datetime

from app.core.market_hours import quote_fresh


def test_latest_indian_close_survives_weekend_but_not_missed_monday_refresh():
    friday_close = datetime(2026, 12, 18, 10)
    assert quote_fresh("EXAMPLE.NS", friday_close, datetime(2026, 12, 20, 6))
    assert quote_fresh("EXAMPLE.NS", friday_close, datetime(2026, 12, 21, 3))
    assert not quote_fresh("EXAMPLE.NS", friday_close, datetime(2026, 12, 21, 6))
    assert quote_fresh("EXAMPLE.NS", datetime(2026, 12, 21, 5, 55), datetime(2026, 12, 21, 6))
    assert not quote_fresh("EXAMPLE.NS", datetime(2026, 12, 21, 6, 1), datetime(2026, 12, 21, 6))


def test_screens_rank_on_the_last_close_while_the_market_is_open():
    from app.core.market_hours import last_close_cutoff

    tuesday_mid_session = datetime(2026, 12, 22, 6)  # 11:30 IST
    monday_close = datetime(2026, 12, 21, 10)
    assert not quote_fresh("EXAMPLE.NS", monday_close, tuesday_mid_session)  # still not a live quote
    assert last_close_cutoff(tuesday_mid_session) == datetime(2026, 12, 21, 9, 30) <= monday_close
    assert last_close_cutoff(datetime(2026, 12, 21, 3)) == datetime(2026, 12, 18, 9, 30)  # Monday pre-open: Friday
