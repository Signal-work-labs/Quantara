"""Fund track records from NAV history, and the peer groups they're compared within."""

from datetime import date, timedelta

import pytest
from sqlalchemy import select

from app.core.clock import utcnow
from app.models.mutual_fund import MutualFund
from app.models.portfolio import Portfolio, PortfolioFund
from app.models.user import User
from app.services import fund_returns
from app.services.fund_returns import cagr, is_growth, peer_group, plan, refresh_fund_returns


def test_peer_groups_merge_amfi_naming_and_group_index_and_gold_funds():
    flexi = "Example Flexi Cap Fund - Direct Plan - Growth"
    assert peer_group(flexi, "Equity Scheme - Flexi Cap Fund") == peer_group(flexi, "Equity Schemes - Flexi Cap Fund") == "flexi cap"
    assert peer_group("Example Liquid Fund - Growth", "Income/Debt Oriented Schemes - Liquid Fund") == "liquid"
    assert peer_group("Example Nifty 50 Index Fund - Direct Plan - Growth", "Other Scheme - Index Funds") == "nifty 50 index"
    assert peer_group("Example Total Market Index Fund - Growth", "Other Scheme - Index Funds") is None  # index unknown
    assert peer_group("Example Gold Savings Fund - Direct Plan - Growth", "Other Scheme - FoF Domestic") == "gold"
    assert peer_group("Example World Gold Mining Overseas Equity FoF - Direct Plan - Growth", "Other Scheme - FoF Overseas") == "fof overseas"
    assert peer_group("Example Fund", None) is None
    assert (plan(flexi), plan("Example Fund - Regular Plan - Growth")) == ("direct", "regular")
    assert is_growth(flexi) and not is_growth("Example Fund - Direct Plan - IDCW Growth Option")


def test_compound_returns_need_history_reaching_back_that_far():
    history = [(date(2027, 1, 1), 100.0), (date(2030, 1, 1), 133.1)]
    assert cagr(history, 3) == 10.0
    assert cagr(history, 5) is None  # the fund is younger than that
    assert cagr(history, 1) is None  # no NAV within 10 days of a year ago
    assert cagr([], 1) is None


@pytest.mark.asyncio
async def test_refresh_fetches_held_funds_and_peers_first_then_every_live_fund_weekly(db_session, monkeypatch):
    monkeypatch.setattr(fund_returns, "PAUSE_SECONDS", 0)
    today = date.today()

    def fund(code, name, category):
        return MutualFund(scheme_code=code, name=f"{name} - Direct Plan - Growth", category=category, nav=132, nav_date=today)

    db_session.add_all([
        fund(600001, "Example Mid Cap Fund", "Equity Scheme - Mid Cap Fund"),
        fund(600002, "Other Mid Cap Fund", "Equity Schemes - Mid Cap Fund"),
        fund(600003, "Example Liquid Fund", "Debt Scheme - Liquid Fund"),  # a suggestion group
        fund(600004, "Example Small Cap Fund", "Equity Scheme - Small Cap Fund"),  # nobody holds one: last
        MutualFund(scheme_code=600005, name="Closed Mid Cap Fund - Direct Plan - Growth", category="Equity Scheme - Mid Cap Fund",
                   nav=10, nav_date=today - timedelta(days=60)),
    ])
    await db_session.flush()
    user = (await db_session.execute(select(User))).scalars().first()
    pf = Portfolio(user_id=user.id, name="Funds")
    pf.funds.append(PortfolioFund(scheme_code=600001, units=1, cost_basis=10))
    db_session.add(pf)
    await db_session.commit()
    asked: list[int] = []

    async def fake_history(client, code):
        asked.append(code)
        return [(today - timedelta(days=1100), 100.0), (today - timedelta(days=366), 120.0), (today, 132.0)]

    monkeypatch.setattr(fund_returns, "fetch_history", fake_history)
    now = utcnow()
    assert await refresh_fund_returns(db_session, now, limit=2) == 2
    assert asked[0] == 600001  # held funds first
    assert await refresh_fund_returns(db_session, now, limit=1) == 1
    assert sorted(asked) == [600001, 600002, 600003]
    assert await refresh_fund_returns(db_session, now) == 1
    assert asked[-1] == 600004 and 600005 not in asked  # the closed fund is never fetched
    held = await db_session.get(MutualFund, 600001)
    assert (held.return_1y_pct, held.return_3y_pct, held.return_5y_pct) == (10.0, 9.7, None)
    assert await refresh_fund_returns(db_session, now + timedelta(days=3)) == 0
    assert await refresh_fund_returns(db_session, now + timedelta(days=8)) == 4


def test_returns_need_a_recent_nav_and_a_history_at_most_a_week_behind_it():
    today = date(2026, 12, 17)
    fund = MutualFund(nav_date=today, returns_as_of=today - timedelta(days=8))
    assert not fund_returns.verified_returns(fund, today)
    fund.returns_as_of = today - timedelta(days=4)  # the history source trails AMFI's NAV file
    assert fund_returns.verified_returns(fund, today)
    fund.returns_as_of = today
    assert fund_returns.verified_returns(fund, today)
    assert not fund_returns.verified_returns(fund, today + timedelta(days=10))


@pytest.mark.asyncio
async def test_a_history_a_few_days_behind_still_gives_returns_and_a_stale_one_keeps_the_last(db_session, monkeypatch):
    monkeypatch.setattr(fund_returns, "PAUSE_SECONDS", 0)
    today = date.today()
    db_session.add(MutualFund(scheme_code=600101, name="Lagging Flexi Cap Fund - Direct Plan - Growth",
                              category="Equity Scheme - Flexi Cap Fund", nav=133, nav_date=today))
    await db_session.commit()
    ends = {"day": today - timedelta(days=4)}

    async def fake_history(client, code):
        return [(ends["day"] - timedelta(days=366), 120.0), (ends["day"], 132.0)]

    monkeypatch.setattr(fund_returns, "fetch_history", fake_history)
    assert await refresh_fund_returns(db_session, utcnow()) == 1
    fund = await db_session.get(MutualFund, 600101)
    assert fund.returns_as_of == today - timedelta(days=4) and fund.return_1y_pct == 10.0
    ends["day"] = today - timedelta(days=20)  # far behind: not used, and the last good record stays
    assert await refresh_fund_returns(db_session, utcnow() + timedelta(days=8)) == 0
    await db_session.refresh(fund)
    assert fund.returns_as_of == today - timedelta(days=4) and fund.return_1y_pct == 10.0
