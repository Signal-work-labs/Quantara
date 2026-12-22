"""P/E history: trailing-year EPS from quarters, split adjustment, staleness and the median."""

from datetime import date

from app.services.valuation import bridged, eps_steps, median_pe, pe_series, stood_in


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


def test_a_missing_quarter_is_bridged_by_the_year_before_and_a_long_hole_is_not():
    steps = [(date(2024, 9, 30), 12.0), (date(2024, 12, 31), 13.0), (date(2026, 3, 31), 16.0), (date(2026, 6, 30), 15.0),
             (date(2027, 12, 31), 18.0)]
    assert bridged(steps) == [(date(2024, 12, 31), date(2026, 3, 31))]
    bridge = bridged(steps)
    assert not stood_in(date(2025, 2, 1), bridge)  # the Mar 2025 quarter hadn't ended: Dec 2024's year is right
    assert stood_in(date(2025, 4, 15), bridge) and not stood_in(date(2026, 4, 15), bridge)


async def test_preload_reads_held_nse_stocks_on_their_filing_basis_and_skips_the_rest(db_session, monkeypatch):
    from app.models.quarterly_result import QuarterlyResult
    from app.services import valuation

    db_session.add(QuarterlyResult(ticker="STD.NS", quarter_end=date(2026, 9, 30), consolidated=False))
    await db_session.commit()
    calls = []

    async def store(db, ticker, consolidated):
        if ticker == "DOWN.NS":
            raise RuntimeError("NSE refused")
        calls.append((ticker, consolidated))

    monkeypatch.setattr(valuation, "store_past_eps", store)
    assert await valuation.preload_past_eps(db_session, ["STD.NS", "NEW.NS", "DOWN.NS", "AAPL", "X.BO"]) == 2
    assert calls == [("STD.NS", False), ("NEW.NS", True)]


def _xbrl(*facts: tuple[str, str, str]) -> str:
    return "".join(f'<in-bse-fin:{tag} contextRef="{ctx}" unitRef="INR">{value}</in-bse-fin:{tag}>' for tag, ctx, value in facts)


def test_book_comes_from_the_equity_total_or_capital_plus_reserves_and_shares_from_capital_over_face():
    from app.services.valuation import parse_past_quarter

    year_end = _xbrl(("PaidUpValueOfEquityShareCapital", "OneD", "1000.00"), ("FaceValueOfEquityShareCapital", "OneD", "2"),
                     ("ReserveExcludingRevaluationReserves", "FourD", "9000.00"))
    half_year = _xbrl(("PaidUpValueOfEquityShareCapital", "OneD", "1000.00"), ("FaceValueOfEquityShareCapital", "OneD", "1"),
                      ("EquityAttributableToOwnersOfParent", "OneI", "12000.00"))
    quarter = _xbrl(("PaidUpValueOfEquityShareCapital", "OneD", "1000.00"), ("FaceValueOfEquityShareCapital", "OneD", "1"))
    assert parse_past_quarter(year_end) == {"eps": None, "book": 10000.0, "shares": 500.0}
    assert parse_past_quarter(half_year)["book"] == 12000.0
    assert parse_past_quarter(quarter) == {"eps": None, "book": None, "shares": 1000.0}


def test_book_per_share_uses_the_last_known_share_count_and_pb_follows_splits():
    from app.services.valuation import book_steps

    books = [(date(2024, 3, 31), 1000.0, 10.0), (date(2024, 6, 30), None, 20.0), (date(2025, 3, 31), 3000.0, None)]
    steps = book_steps(books)
    assert steps == [(date(2024, 3, 31), 100.0), (date(2025, 3, 31), 150.0)]  # 20 shares after a 1:1 issue
    out = pe_series([(date(2025, 5, 1), 300.0)], steps, [(date(2025, 4, 1), 2.0)])
    assert out == [(date(2025, 5, 1), 4.0, 75.0)]  # the split halves book per share like EPS


async def test_quarters_stored_before_book_value_are_read_again_once(db_session, monkeypatch):
    from sqlalchemy import select

    from app.models.quarterly_result import QuarterlyEps
    from app.services import valuation

    db_session.add_all([
        QuarterlyEps(ticker="OLD.NS", quarter_end=date(2023, 3, 31), consolidated=True, eps=5.0, book_read=False),
        QuarterlyEps(ticker="OLD.NS", quarter_end=date(2023, 6, 30), consolidated=True, eps=4.0, book_read=True),
    ])
    await db_session.commit()
    fetched = []

    async def nse_json(path, ttl):
        return ["listing"]

    async def download(url, **kw):
        fetched.append(url)
        return _xbrl(("PaidUpValueOfEquityShareCapital", "OneD", "100"), ("FaceValueOfEquityShareCapital", "OneD", "1"),
                     ("ReserveExcludingRevaluationReserves", "FourD", "900")).encode(), None, None

    monkeypatch.setattr(valuation.nse_market, "nse_json", nse_json)
    monkeypatch.setattr(valuation.earnings, "pick_annual", lambda rows, c: {date(2023, 3, 31): "a", date(2023, 6, 30): "b"})
    monkeypatch.setattr(valuation.filing_provider, "_download", download)
    await valuation.store_past_eps(db_session, "OLD.NS", True, now=1e9)
    assert fetched == ["a"]  # the June quarter has no balance sheet: not fetched again
    row = (await db_session.execute(select(QuarterlyEps).where(QuarterlyEps.quarter_end == date(2023, 3, 31)))).scalar_one()
    await db_session.refresh(row)
    assert (row.eps, row.book, row.shares, row.book_read) == (5.0, 1000.0, 100.0, True)
