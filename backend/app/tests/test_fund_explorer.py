"""The fund explorer: live growth funds, searchable, by peer group, best track record first."""

from datetime import date, timedelta

import pytest

from app.models.mutual_fund import MutualFund
from app.tests.test_access_controls import _auth_headers


@pytest.mark.asyncio
async def test_explorer_filters_sorts_and_compares_with_peers(client, db_session):
    today = date.today()

    def fund(code, name, category="Equity Scheme - Mid Cap Fund", r3=None, r1=None, **kw):
        return MutualFund(scheme_code=code, name=name, category=category, nav=kw.get("nav", 10.0), prev_nav=kw.get("prev"),
                          nav_date=kw.get("nav_date", today), returns_as_of=kw.get("returns_as_of", today), return_1y_pct=r1, return_3y_pct=r3)

    mids = [fund(700000 + i, f"Example Mid {i} Fund - Direct Plan - Growth", r3=10.0 + i, r1=5.0) for i in range(5)]  # median 3y 12
    db_session.add_all([
        *mids,
        fund(700010, "Example Mid 0 Fund - Regular Plan - Growth", r3=9.0),
        fund(700011, "Example Mid 0 Fund - Direct Plan - IDCW", r3=10.0),  # payout option: left out
        fund(700012, "New Mid Fund - Direct Plan - Growth", nav=11.0, prev=10.0, r3=99.0, returns_as_of=today - timedelta(days=8)),  # too old a return
        fund(700013, "Example Liquid Fund - Direct Plan - Growth", "Debt Scheme - Liquid Fund", r3=6.5),
        fund(700014, "Closed Mid Fund - Direct Plan - Growth", r3=30.0, nav_date=today - timedelta(days=60)),
    ])
    await db_session.commit()
    headers = await _auth_headers(client)

    data = (await client.get("/api/v1/funds", headers=headers)).json()
    names = [f["name"] for f in data["funds"]]
    assert data["total"] == 7 and names[0] == "Example Mid 4 Fund - Direct Plan - Growth"
    assert names[-1] == "New Mid Fund - Direct Plan - Growth"  # no record: last
    assert {"group": "mid cap", "count": 6} in data["groups"] and data["with_returns"] == 6
    top = data["funds"][0]
    assert top["vs_peers_3y"] == 2.0 and top["plan"] == "direct"
    new = data["funds"][-1]
    assert new["day_change_pct"] == 10.0 and new["vs_peers_3y"] is None and new["return_3y_pct"] is None

    liquid = (await client.get("/api/v1/funds?group=liquid", headers=headers)).json()
    both = (await client.get("/api/v1/funds?group=liquid|mid cap", headers=headers)).json()
    assert {f["group"] for f in both["funds"]} == {"liquid", "mid cap"} and both["total"] > liquid["total"]
    assert [f["scheme_code"] for f in liquid["funds"]] == [700013]
    regular = (await client.get("/api/v1/funds?plan=regular", headers=headers)).json()
    assert [f["scheme_code"] for f in regular["funds"]] == [700010]
    found = (await client.get("/api/v1/funds?q=mid 3", headers=headers)).json()
    assert [f["scheme_code"] for f in found["funds"]] == [700003]
    page = (await client.get("/api/v1/funds?sort=name&limit=2&offset=1", headers=headers)).json()
    assert len(page["funds"]) == 2 and page["total"] == 7
    assert (await client.get("/api/v1/funds?sort=bogus", headers=headers)).status_code == 422
    assert (await client.get("/api/v1/funds")).status_code == 401


@pytest.mark.asyncio
async def test_fund_page_ranks_among_peers_and_shows_holdings(client, db_session, monkeypatch):
    from datetime import date as d

    from app.api.v1 import funds as funds_api
    from app.models.mutual_fund import FundHolding
    from app.services import fund_holdings

    today = date.today()
    db_session.add_all([MutualFund(scheme_code=710000 + i, name=f"Example Mid {i} Fund - Direct Plan - Growth",
                                   category="Equity Scheme - Mid Cap Fund", nav=10.0 + i, prev_nav=10.0, nav_date=today,
                                   returns_as_of=today, return_3y_pct=10.0 + i) for i in range(5)])
    await db_session.flush()
    db_session.add_all([
        FundHolding(scheme_code=710003, name="Example Bank", ticker="EXBANK.NS", kind="equity", sector="Financial Services", weight=8.0),
        FundHolding(scheme_code=710003, name="Example Soft", ticker=None, kind="equity", sector="Information Technology", weight=5.0),
        FundHolding(scheme_code=710003, name="Other Bank", ticker=None, kind="equity", sector="Financial Services", weight=4.0),
        FundHolding(scheme_code=710003, name="Cash and equivalents", ticker=None, kind="cash", sector=None, weight=3.0),
    ])
    await db_session.commit()
    calls = []

    async def history(client, code):
        calls.append(code)
        return [(d(2020, 1, 1), 5.0), (today - timedelta(days=30), 12.0), (today, 13.0)]

    monkeypatch.setattr(funds_api, "fetch_history", history)
    headers = await _auth_headers(client)
    data = (await client.get("/api/v1/funds/710003", headers=headers)).json()
    assert data["fund"]["return_3y_pct"] == 13.0 and data["peers"] == 5 and data["peer_median_3y"] == 12.0 and data["rank_3y"] == 2
    assert [p["nav"] for p in data["history"]] == [12.0, 13.0]  # five years at most

    async def not_on_groww(client, fund):
        return None

    monkeypatch.setattr(fund_holdings, "fetch_scheme", not_on_groww)
    held = (await client.get("/api/v1/funds/710003/holdings", headers=headers)).json()
    assert [h["name"] for h in held["holdings"]][0] == "Example Bank" and len(held["holdings"]) == 4  # not found: keeps what it had
    assert held["sectors"][0] == {"name": "Financial Services", "weight": 12.0}
    assert {"name": "cash", "weight": 3.0} in held["kinds"]
    await client.get("/api/v1/funds/710003", headers=headers)
    assert calls == [710003]  # the history is cached
    assert (await client.get("/api/v1/funds/999999", headers=headers)).status_code == 404


@pytest.mark.asyncio
async def test_opening_a_fund_nobody_holds_fetches_its_holdings_once_a_week(client, db_session, monkeypatch):
    from app.services import fund_holdings

    db_session.add(MutualFund(scheme_code=720001, name="Example Value Fund - Direct Plan - Growth", nav=10.0, nav_date=date.today()))
    await db_session.commit()
    calls = []

    async def groww(client, fund):
        calls.append(fund.scheme_code)
        return "example-value-fund", {"scheme_code": fund.scheme_code, "holdings": [
            {"company_name": "Example Bank Ltd", "nature_name": "EQUITY", "sector_name": "Financial", "corpus_per": 7.5,
             "portfolio_date": "2026-11-29T18:30:00.000Z"},
            {"company_name": "TREPS", "nature_name": "CASH", "sector_name": None, "corpus_per": 2.0}]}

    monkeypatch.setattr(fund_holdings, "fetch_scheme", groww)
    headers = await _auth_headers(client)
    data = (await client.get("/api/v1/funds/720001/holdings", headers=headers)).json()
    assert [h["name"] for h in data["holdings"]] == ["Example Bank Ltd", "TREPS"] and data["as_of"] == "2026-11-30"
    await client.get("/api/v1/funds/720001/holdings", headers=headers)
    assert calls == [720001]  # checked this week: not fetched again
    assert (await client.get("/api/v1/funds/999999/holdings", headers=headers)).status_code == 404
