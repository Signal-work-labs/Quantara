"""Daily verdict snapshots and the track record built from them."""

from datetime import date, timedelta

import pytest
from sqlalchemy import func, select

from app.models.stock import Stock
from app.models.verdict_snapshot import VerdictSnapshot
from app.services.verdict_tracking import snapshot_verdicts, track_record

DAY0 = date(2026, 1, 5)


@pytest.mark.asyncio
async def test_snapshot_records_each_rated_stock_once_a_day(db_session):
    db_session.add_all([
        Stock(ticker="GOOD", sector="Technology", price=100.0, research_score=80.0, risk_score=50.0),
        Stock(ticker="NOREPORT", price=10.0, risk_score=50.0),  # unrated: no research yet
    ])
    await db_session.commit()

    assert await snapshot_verdicts(db_session, DAY0) == 3  # one per risk profile
    await snapshot_verdicts(db_session, DAY0)  # the job runs every 15 minutes; the day is already recorded
    count = (await db_session.execute(select(func.count()).select_from(VerdictSnapshot))).scalar_one()
    assert count == 3
    moderate = (await db_session.execute(
        select(VerdictSnapshot).where(VerdictSnapshot.risk_level == "Moderate")
    )).scalar_one()
    assert moderate.verdict == "Buy" and moderate.price == 100.0
    assert moderate.research_score is not None and moderate.risk_alignment_score is not None  # the score's parts


@pytest.mark.asyncio
async def test_track_record_compares_each_verdict_with_all_rated_stocks(db_session):
    def snap(day, ticker, verdict, price):
        return VerdictSnapshot(day=day, ticker=ticker, risk_level="Moderate", verdict=verdict, final_score=60, price=price)

    later = DAY0 + timedelta(days=32)  # the job missed day 30; a price within a week still counts
    db_session.add_all([
        snap(DAY0, "UP", "Buy", 100.0), snap(later, "UP", "Buy", 120.0),  # +20%
        snap(DAY0, "FLAT", "Hold", 50.0), snap(later, "FLAT", "Hold", 50.0),  # 0%
        snap(DAY0, "DOWN", "Avoid", 10.0), snap(later, "DOWN", "Avoid", 8.0),  # -20%
        snap(DAY0, "GONE", "Buy", 10.0),  # no later price: left out
    ])
    await db_session.commit()

    early = await track_record(db_session, "Moderate", 30, today=DAY0 + timedelta(days=10))
    assert early["verdicts"] == [] and early["first_results_on"] == DAY0 + timedelta(days=30)

    record = await track_record(db_session, "Moderate", 30, today=later)
    assert record["all_rated_avg_return_pct"] == 0.0
    by_verdict = {v["verdict"]: v for v in record["verdicts"]}
    assert by_verdict["Buy"] == {"verdict": "Buy", "count": 1, "stocks": 1, "avg_return_pct": 20.0,
                                 "vs_all_rated_pct": 20.0, "share_that_rose_pct": 100.0}
    assert by_verdict["Avoid"]["vs_all_rated_pct"] == -20.0
    assert (await track_record(db_session, "Aggressive", 30, today=later))["verdicts"] == []


@pytest.mark.asyncio
async def test_a_stock_called_on_many_days_counts_once(db_session):
    def snap(day, ticker, price):
        return VerdictSnapshot(day=day, ticker=ticker, risk_level="Moderate", verdict="Buy", final_score=60, price=price)

    d1, d2 = DAY0, DAY0 + timedelta(days=1)
    db_session.add_all([
        # SAME is a Buy on two days and rose 10% both times; ONCE fell 10%
        snap(d1, "SAME", 100.0), snap(d2, "SAME", 100.0),
        snap(d1 + timedelta(days=30), "SAME", 110.0), snap(d2 + timedelta(days=30), "SAME", 110.0),
        snap(d1, "ONCE", 100.0), snap(d1 + timedelta(days=30), "ONCE", 90.0),
    ])
    await db_session.commit()

    [buy] = (await track_record(db_session, "Moderate", 30, today=DAY0 + timedelta(days=40)))["verdicts"]
    assert buy["count"] == 3 and buy["stocks"] == 2
    assert buy["avg_return_pct"] == 0.0  # +10% and -10%, not (10 + 10 - 10) / 3
    assert buy["share_that_rose_pct"] == 50.0


@pytest.mark.asyncio
async def test_track_record_endpoint_only_takes_known_horizons(client):
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    ok = await client.get("/api/v1/recommendations/track-record?horizon_days=90", headers=headers)
    assert ok.status_code == 200 and ok.json()["verdicts"] == [] and ok.json()["risk_level"] == "Moderate"
    assert (await client.get("/api/v1/recommendations/track-record?horizon_days=7", headers=headers)).status_code == 422


def test_a_verdict_change_names_the_part_that_moved_the_score_most():
    from app.services.holding_updates import moved_most

    def snap(research, signal, fit=70.0, macro=50.0):
        return VerdictSnapshot(research_score=research, signal_score=signal, risk_alignment_score=fit, macro_fit_score=macro)

    # Research moved 12 points (×0.4 = 4.8), signals 10 (×0.3 = 3.0): research is named
    assert moved_most(snap(60, 50), snap(72, 60)) == ", mostly the research outlook 60 → 72"
    assert moved_most(snap(60, 50), snap(60, 51)) == ""  # 0.3 of a point: nothing stands out
    assert moved_most(VerdictSnapshot(), snap(72, 60)) == ""  # taken before the parts were stored


@pytest.mark.asyncio
async def test_numbers_only_verdicts_are_recorded_for_the_largest_nse_stocks(db_session, monkeypatch):
    from datetime import datetime

    from app.services import verdict_tracking

    monkeypatch.setattr(verdict_tracking, "DATA_UNIVERSE", 2)
    fresh, stale = datetime.utcnow(), datetime.utcnow() - timedelta(days=30)
    numbers = {"roe_pct": 25.0, "pe_ratio": 15.0, "revenue_growth_pct": 20.0, "debt_to_equity": 0.2, "return_1y_pct": 10.0}
    db_session.add_all([
        Stock(ticker="BIG.NS", price=100.0, price_updated_at=fresh, market_cap=9e12, **numbers),
        Stock(ticker="MID.NS", price=50.0, price_updated_at=fresh, market_cap=5e12, **numbers),
        Stock(ticker="TINY.NS", price=5.0, price_updated_at=fresh, market_cap=1e9, **numbers),  # outside the top 2
        Stock(ticker="OLD.NS", price=80.0, price_updated_at=stale, market_cap=8e12, **numbers),  # no recent price
        Stock(ticker="AAPL", price=200.0, price_updated_at=fresh, market_cap=3e13, **numbers),  # not NSE
        # Also has a report: its AI verdict and its numbers-only verdict are both kept, apart
        Stock(ticker="GOOD", sector="Technology", price=100.0, research_score=80.0, risk_score=50.0),
    ])
    await db_session.commit()

    assert await snapshot_verdicts(db_session, DAY0) == 3 + 2
    await snapshot_verdicts(db_session, DAY0)  # later passes that day add nothing
    rows = (await db_session.execute(select(VerdictSnapshot.ticker, VerdictSnapshot.basis, VerdictSnapshot.risk_level)
                                     .where(VerdictSnapshot.basis == "data"))).all()
    assert sorted(rows) == [("BIG.NS", "data", "Moderate"), ("MID.NS", "data", "Moderate")]

    # Each basis has its own record
    later = DAY0 + timedelta(days=30)
    db_session.add(VerdictSnapshot(day=later, ticker="BIG.NS", risk_level="Moderate", basis="data", verdict="Buy",
                                   final_score=70, price=110.0))
    await db_session.commit()
    data = await track_record(db_session, "Aggressive", 30, today=later, basis="data")
    assert data["basis"] == "data" and data["risk_level"] == "Moderate"  # the only profile recorded
    assert [(v["verdict"], v["stocks"], v["avg_return_pct"]) for v in data["verdicts"]] == [("Hold", 1, 10.0)]  # its day-0 call
    assert (await track_record(db_session, "Moderate", 30, today=later))["verdicts"] == []  # AI: no later price
