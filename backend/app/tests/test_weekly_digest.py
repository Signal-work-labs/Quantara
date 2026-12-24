from datetime import date, datetime, timedelta

import pandas as pd
import pytest
from redis.asyncio import Redis
from sqlalchemy import select

from app.core.clock import utcnow
from app.core.config import settings
from app.models.portfolio import Portfolio, PortfolioPosition
from app.models.stock import Stock
from app.models.user import User
from app.services import price_service, weekly_digest
from app.services.event_alerts import IST

MONDAY = date(2030, 1, 7)


def test_weekly_text_sums_the_week_and_names_movers_laggards_and_whats_coming():
    rows = [("Example A", 1100.0, 1000.0), ("Example B", 450.0, 500.0), ("Example C", 300.0, 300.0)]
    text = weekly_digest.weekly_text(rows, 0.8, [("Example B", 12.4), ("Example D", 3.0), ("Example E", 2.0), ("Example F", 1.0)],
                                     4, ["Example A results Wed"], MONDAY)
    assert "Your week>, to Fri 04 Jan*" in text
    assert "Portfolio ₹1,850: +₹50 (+2.78%) on the week · NIFTY 50 +0.80%" in text
    assert "Up most: Example A +10.0%" in text and "Down most: Example B -10.0%" in text
    assert "Example C" not in text  # flat: not a mover
    assert "Trailing their peers (4): Example B 12 pts behind, Example D 3 pts behind, Example E 2 pts behind and more" in text
    assert text.endswith("This week: Example A results Wed")


def test_money_uses_indian_grouping():
    assert [weekly_digest._money(v) for v in (0, 999, 1000, 147082, 12345678.4)] == ["₹0", "₹999", "₹1,000", "₹1,47,082", "₹1,23,45,678"]
    assert (weekly_digest._money(-1589, True), weekly_digest._money(50, True), weekly_digest._money(-0.3, True)) == ("-₹1,589", "+₹50", "₹0")


def test_close_is_the_last_on_or_before_the_day(monkeypatch):
    days = pd.to_datetime(["2029-12-27", "2029-12-28", "2030-01-03"])
    frame = pd.DataFrame({("Close", "AAA.NS"): [10.0, 11.0, 12.0], ("Close", "^NSEI"): [100.0, None, 102.0]}, index=days)
    monkeypatch.setattr("yfinance.download", lambda *a, **k: frame)
    assert weekly_digest.fetch_closes(["AAA.NS", "^NSEI", "GONE.NS"], date(2029, 12, 30)) == {"AAA.NS": 11.0, "^NSEI": 100.0}


@pytest.mark.asyncio
async def test_build_weekly_values_last_week_at_todays_shares(db_session, monkeypatch):
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    user = (await db_session.execute(select(User))).scalars().first()
    db_session.add_all([Stock(ticker="AAA.NS", name="Example A", sector="Banks", price=110.0, price_updated_at=utcnow()),
                        Stock(ticker="BBB.NS", name="Example B", sector="Energy", price=90.0, price_updated_at=utcnow())])
    await db_session.flush()
    pf = Portfolio(user_id=user.id, name="Main")
    pf.positions = [PortfolioPosition(ticker="AAA.NS", shares=10, cost_basis=90, weight=0.5),
                    PortfolioPosition(ticker="BBB.NS", shares=10, cost_basis=90, weight=0.5)]
    db_session.add(pf)
    await db_session.commit()

    async def prices(stocks, funds, day):
        assert day == date(2029, 12, 30)
        return {"AAA.NS": 100.0, "BBB.NS": 100.0}

    async def events(today):
        return {"earnings": [{"ticker": "AAA.NS", "date": "2030-01-09"}, {"ticker": "AAA.NS", "date": "2030-02-01"}]}

    async def dividends(held, today):
        return [("BBB.NS", date(2030, 1, 10), 2.0, "Dividend - Rs 2 Per Share")]
    monkeypatch.setattr(weekly_digest, "prices_on", prices)
    monkeypatch.setattr(weekly_digest, "event_feeds", events)
    monkeypatch.setattr("app.services.dividends.upcoming_dividends", dividends)

    text = await weekly_digest.build_weekly(db_session, user.id, MONDAY)
    assert "Portfolio ₹2,000: ₹0 (+0.00%) on the week" in text  # 1,100 + 900 against 1,000 + 1,000
    assert "Up most: Example A +10.0%" in text and "Down most: Example B -10.0%" in text
    assert "This week: Example A results Wed; Example B goes ex Thu (₹20 dividend)" in text  # February's too far off
    assert await weekly_digest.build_weekly(db_session, 999999, MONDAY) is None


@pytest.mark.asyncio
async def test_weekly_goes_once_on_monday_morning_and_retries_a_failed_send(monkeypatch):
    sent: list[int] = []
    up = [False]

    async def fake_slack(text, uid):
        sent.append(uid)
        return up[0]

    async def built(db, uid, today):
        return f"week of {uid}"
    monkeypatch.setattr(settings, "slack_bot_token", "x")
    monkeypatch.setattr(settings, "slack_users", "UEXAMPLE:8")
    monkeypatch.setattr("app.services.notify.notify_slack", fake_slack)
    monkeypatch.setattr(weekly_digest, "build_weekly", built)
    key = "weekly:sent:2030-01-07:8"
    redis = Redis.from_url(settings.redis_url)
    await redis.delete(key)
    try:
        assert not await weekly_digest.send_weekly_digest_if_due(datetime(2030, 1, 8, 9, tzinfo=IST))  # Tuesday
        assert not await weekly_digest.send_weekly_digest_if_due(datetime(2030, 1, 7, 7, tzinfo=IST))  # too early
        assert not await weekly_digest.send_weekly_digest_if_due(datetime(2030, 1, 7, 8, 5, tzinfo=IST))  # Slack down
        up[0] = True
        assert await weekly_digest.send_weekly_digest_if_due(datetime(2030, 1, 7, 8, 15, tzinfo=IST))
        assert not await weekly_digest.send_weekly_digest_if_due(datetime(2030, 1, 7, 8, 25, tzinfo=IST))
        assert sent == [8, 8]
    finally:
        await redis.delete(key)
        await redis.aclose()


@pytest.mark.asyncio
async def test_weekly_dm_lists_verdicts_that_changed_over_the_week(db_session):

    from app.models.verdict_snapshot import VerdictSnapshot
    from app.services.event_alerts import verdict_changes
    from app.services.weekly_digest import weekly_text

    monday = date(2026, 12, 14)

    def snap(day, ticker, verdict):
        return VerdictSnapshot(day=day, ticker=ticker, risk_level="Moderate", verdict=verdict, final_score=60, price=10)

    db_session.add_all([
        Stock(ticker="EXLABS.NS", name="Example Labs"), Stock(ticker="STEADY.NS", name="Steady Co"),
        snap(date(2026, 12, 4), "EXLABS.NS", "Hold"), snap(date(2026, 12, 4), "STEADY.NS", "Hold"),
        snap(date(2026, 12, 10), "EXLABS.NS", "Avoid"),  # mid-week wobble: only the ends are compared
        snap(date(2026, 12, 11), "EXLABS.NS", "Buy"), snap(date(2026, 12, 11), "STEADY.NS", "Hold"),
    ])
    await db_session.commit()

    line = await verdict_changes(db_session, {"EXLABS.NS", "STEADY.NS"}, "Moderate", monday, timedelta(days=7))
    assert line == "Verdicts changed since Fri 04 Dec: Example Labs Hold → Buy"
    assert await verdict_changes(db_session, {"STEADY.NS"}, "Moderate", monday, timedelta(days=7)) is None
    assert await verdict_changes(db_session, {"EXLABS.NS"}, "Moderate", monday, timedelta(days=30)) is None  # no record that old
    assert line in weekly_text([("Example Labs", 110.0, 100.0)], 1.0, [], 0, [], monday, line)

    # With the score's parts stored, the line says what moved it
    db_session.add_all([
        VerdictSnapshot(day=date(2026, 12, 15), ticker="EXLABS.NS", risk_level="Moderate", verdict="Buy", final_score=62, price=10,
                        research_score=60, signal_score=50, risk_alignment_score=70, macro_fit_score=50),
        VerdictSnapshot(day=date(2026, 12, 16), ticker="EXLABS.NS", risk_level="Moderate", verdict="Hold", final_score=55, price=10,
                        research_score=44, signal_score=51, risk_alignment_score=70, macro_fit_score=50),
    ])
    await db_session.commit()
    why = await verdict_changes(db_session, {"EXLABS.NS"}, "Moderate", date(2026, 12, 16), timedelta(days=1))
    assert why == "Verdicts changed since Tue 15 Dec: Example Labs Buy → Hold (mostly the research outlook 60 → 44)"


@pytest.mark.asyncio
async def test_the_daily_digest_reports_results_filed_since_the_last_one(db_session):
    from app.models.quarterly_result import QuarterlyResult
    from app.services.event_alerts import new_results

    def result(ticker, quarter, profit, filed):
        return QuarterlyResult(ticker=ticker, quarter_end=quarter, consolidated=True, profit=profit, filed_at=filed)

    monday = date(2026, 12, 14)
    db_session.add_all([
        Stock(ticker="EXLABS.NS", name="Example Labs"), Stock(ticker="STEADY.NS", name="Steady Co"),
        result("EXLABS.NS", date(2025, 9, 30), 1e8, datetime(2025, 11, 1)),
        result("EXLABS.NS", date(2026, 9, 30), 1.2e8, datetime(2026, 12, 12, 6)),  # Saturday: after Friday's digest
        result("STEADY.NS", date(2026, 9, 30), 5e7, datetime(2026, 12, 11, 9)),  # Friday before 16:00 IST: Friday's
    ])
    await db_session.commit()

    lines = await new_results(db_session, {"EXLABS.NS", "STEADY.NS"}, monday)
    assert lines == ["Example Labs: results for the quarter to 30 Sep 2026: profit ₹12 Cr, up 20% on a year ago"]
    assert await new_results(db_session, {"EXLABS.NS"}, monday + timedelta(days=1)) == []  # sent once
    assert await new_results(db_session, set(), monday) == []
