from datetime import datetime

from app.core.market_hours import quote_fresh


def test_latest_indian_close_survives_weekend_but_not_missed_monday_refresh():
    friday_close = datetime(2026, 12, 18, 10)
    assert quote_fresh("EXAMPLE.NS", friday_close, datetime(2026, 12, 20, 6))
    assert quote_fresh("EXAMPLE.NS", friday_close, datetime(2026, 12, 21, 3))
    assert not quote_fresh("EXAMPLE.NS", friday_close, datetime(2026, 12, 21, 6))
    assert quote_fresh("EXAMPLE.NS", datetime(2026, 12, 21, 5, 55), datetime(2026, 12, 21, 6))
    assert not quote_fresh("EXAMPLE.NS", datetime(2026, 12, 21, 6, 1), datetime(2026, 12, 21, 6))
