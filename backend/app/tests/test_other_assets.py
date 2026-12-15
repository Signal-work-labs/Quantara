from datetime import date, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.api.v1.assets import AssetIn, value_on


def test_deposits_grow_at_their_rate_until_they_mature_and_cash_stays_as_entered():
    start = date(2025, 1, 1)
    fd = AssetIn(kind="fd", name="Example FD", amount=100000, as_of=start, rate_pct=7)
    assert value_on(fd, start) == (100000, False)
    assert value_on(fd, date(2026, 1, 1))[0] == pytest.approx(107000, rel=1e-3)
    assert value_on(fd, start - timedelta(days=30))[0] == 100000  # never shrinks before its date
    matured = AssetIn(kind="fd", name="Example FD", amount=100000, as_of=start, rate_pct=7, matures_on=date(2026, 1, 1))
    assert value_on(matured, date(2027, 6, 1))[0] == pytest.approx(107000, rel=1e-3)  # no interest after maturity
    cash = AssetIn(kind="cash", name="Savings", amount=50000, as_of=start, rate_pct=7)  # a rate on cash is ignored
    assert value_on(cash, date(2026, 1, 1)) == (50000, False)


def test_gold_follows_the_gold_price_since_its_date_and_stays_put_without_one():
    gold = AssetIn(kind="gold", name="Coins", amount=50000, as_of=date(2026, 3, 2))  # a Monday
    closes = {date(2026, 2, 27): 60.0, date(2026, 12, 15): 75.0}  # Friday's close counts for the Monday
    assert value_on(gold, date(2026, 12, 16), closes) == (62500, True)
    assert value_on(gold, date(2026, 12, 16), {}) == (50000, False)  # Yahoo unreachable
    old = AssetIn(kind="gold", name="Old coins", amount=50000, as_of=date(2019, 1, 1))  # before the price history
    assert value_on(old, date(2026, 12, 16), closes) == (50000, False)


@pytest.mark.asyncio
async def test_the_daily_digest_reminds_of_what_matures_within_a_week(db_session):
    from app.models.other_asset import OtherAsset
    from app.models.user import User
    from app.services.event_alerts import maturities

    user = (await db_session.execute(select(User).limit(1))).scalar_one()
    today = date(2026, 12, 16)
    for name, days in (("Soon FD", 3), ("Today FD", 0), ("Later FD", 8), ("Past FD", -1)):
        db_session.add(OtherAsset(user_id=user.id, kind="fd", name=name, amount=1000, as_of=date(2026, 1, 1),
                                  matures_on=today + timedelta(days=days)))
    await db_session.commit()
    assert await maturities(db_session, user.id, today) == [
        "Today FD matures today: plan where the money goes next",
        "Soon FD matures on Sat 19 Dec: plan where the money goes next"]


@pytest.mark.asyncio
async def test_add_list_edit_and_delete_only_your_own(client: AsyncClient):
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    today = date.today().isoformat()
    ppf = (await client.post("/api/v1/assets/", headers=headers,
                             json={"kind": "ppf", "name": "PPF", "amount": 200000, "as_of": today, "rate_pct": 7.1})).json()
    await client.post("/api/v1/assets/", headers=headers, json={"kind": "cash", "name": "Savings", "amount": 50000, "as_of": today})
    body = (await client.get("/api/v1/assets/", headers=headers)).json()
    assert body["total"] == 250000 and body["by_class"] == {"cash": 50000, "debt": 200000}
    assert [a["name"] for a in body["assets"]] == ["Savings", "PPF"]

    edited = await client.put(f"/api/v1/assets/{ppf['id']}", headers=headers, json={**ppf, "amount": 210000})
    assert edited.status_code == 200 and edited.json()["value"] == 210000
    future = (date.today() + timedelta(days=2)).isoformat()
    assert (await client.post("/api/v1/assets/", headers=headers, json={"kind": "fd", "name": "x", "amount": 1, "as_of": future})).status_code == 422
    assert (await client.post("/api/v1/assets/", headers=headers, json={"kind": "car", "name": "x", "amount": 1, "as_of": today})).status_code == 422
    cash_maturing = {"kind": "cash", "name": "x", "amount": 1, "as_of": today, "matures_on": today}
    assert (await client.post("/api/v1/assets/", headers=headers, json=cash_maturing)).status_code == 422

    assert (await client.delete(f"/api/v1/assets/{ppf['id']}", headers=headers)).status_code == 204
    assert (await client.delete(f"/api/v1/assets/{ppf['id']}", headers=headers)).status_code == 404
    assert (await client.get("/api/v1/assets/")).status_code in (401, 403)
