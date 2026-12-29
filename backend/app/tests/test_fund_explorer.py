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
        fund(700012, "New Mid Fund - Direct Plan - Growth", nav=11.0, prev=10.0, r3=99.0, returns_as_of=today - timedelta(days=1)),  # unverified old return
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
