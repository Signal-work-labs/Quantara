"""P/E history: trailing-year EPS from quarters, split adjustment, staleness and the median."""

from datetime import date

from app.services.valuation import eps_steps, median_pe, pe_series


def test_steps_sum_each_run_of_four_quarters():
    quarters = [(date(2024, 6, 30), 3.0), (date(2024, 9, 30), 3.0), (date(2024, 12, 31), 3.0), (date(2025, 3, 31), 3.0),
                (date(2025, 6, 30), 4.0)]
    assert eps_steps(quarters) == [(date(2025, 3, 31), 12.0), (date(2025, 6, 30), 13.0)]


def test_a_missing_quarter_or_eps_makes_no_trailing_year():
    gap = [(date(2024, 6, 30), 3.0), (date(2024, 9, 30), 3.0), (date(2025, 3, 31), 3.0), (date(2025, 6, 30), 3.0)]
    no_eps = [(date(2024, 6, 30), 3.0), (date(2024, 9, 30), None), (date(2024, 12, 31), 3.0), (date(2025, 3, 31), 3.0)]
    assert eps_steps(gap) == [] and eps_steps(no_eps) == []


def test_pe_divides_eps_reported_before_a_split_and_stops_when_stale():
    steps = [(date(2024, 3, 31), 20.0)]
    closes = [(date(2024, 3, 1), 100.0), (date(2024, 5, 1), 200.0), (date(2024, 9, 2), 100.0), (date(2025, 9, 1), 100.0)]
    splits = [(date(2024, 8, 1), 2.0)]  # 1:1 bonus: Yahoo's closes before it are already halved
    out = pe_series(closes, steps, splits)
    assert out == [(date(2024, 3, 1), None, None), (date(2024, 5, 1), 20.0, 10.0),
                   (date(2024, 9, 2), 10.0, 10.0), (date(2025, 9, 1), None, None)]
    assert median_pe(out) == 15.0


def test_a_loss_has_no_pe():
    assert pe_series([(date(2024, 5, 1), 50.0)], [(date(2024, 3, 31), -2.0)], []) == [(date(2024, 5, 1), None, -2.0)]
