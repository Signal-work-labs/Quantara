import pandas as pd

from app.services.backtest import _cached


def test_prices_cache_preserves_dates_and_multiindex_columns(tmp_path):
    prices = pd.DataFrame(
        [[10.0, 9.0], [11.0, 10.0]],
        index=pd.date_range("2026-04-01", periods=2, tz="Asia/Kolkata"),
        columns=pd.MultiIndex.from_tuples([("SAMPLE.NS", "Close"), ("SAMPLE.NS", "Adj Close")]),
    )

    def unexpected_fetch():
        raise AssertionError("Valid cache should be reused")

    (tmp_path / "prices.pkl").write_text("legacy cache is not consulted")
    _cached(tmp_path, "prices", lambda: prices)
    stored = _cached(tmp_path, "prices", unexpected_fetch)
    pd.testing.assert_frame_equal(prices, stored, check_freq=False, check_dtype=False)


def test_statements_cache_round_trips_and_refreshes_invalid_data(tmp_path):
    income = pd.DataFrame([[10.0]], index=["Total Revenue"], columns=pd.to_datetime(["2026-03-31"]))
    balance = pd.DataFrame([[20.0]], index=["Total Assets"], columns=pd.to_datetime(["2026-03-31"]))
    _cached(tmp_path, "statement", lambda: (income, balance), frame_count=2)

    def unexpected_fetch():
        raise AssertionError("Valid cache should be reused")

    old_income, old_balance = _cached(tmp_path, "statement", unexpected_fetch, frame_count=2)
    pd.testing.assert_frame_equal(income, old_income, check_dtype=False)
    pd.testing.assert_frame_equal(balance, old_balance, check_dtype=False)
    next(tmp_path.glob("*.json")).write_text("incomplete cache data")
    fixed_income, _ = _cached(tmp_path, "statement", lambda: (income, balance), frame_count=2)
    pd.testing.assert_frame_equal(income, fixed_income)
