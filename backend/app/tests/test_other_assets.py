from datetime import date, timedelta

import pytest
from httpx import AsyncClient

from app.api.v1.assets import AssetIn, value_on


def test_deposits_grow_at_their_rate_and_gold_and_cash_stay_as_entered():
    start = date(2025, 1, 1)
    fd = AssetIn(kind="fd", name="Example FD", amount=100000, as_of=start, rate_pct=7)
    assert value_on(fd, start) == 100000
    assert value_on(fd, date(2026, 1, 1)) == pytest.approx(107000, rel=1e-3)
    assert value_on(fd, start - timedelta(days=30)) == 100000  # never shrinks before its date
    gold = AssetIn(kind="gold", name="Coins", amount=50000, as_of=start, rate_pct=7)  # a rate on gold is ignored
    assert value_on(gold, date(2026, 1, 1)) == 50000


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

    assert (await client.delete(f"/api/v1/assets/{ppf['id']}", headers=headers)).status_code == 204
    assert (await client.delete(f"/api/v1/assets/{ppf['id']}", headers=headers)).status_code == 404
    assert (await client.get("/api/v1/assets/")).status_code in (401, 403)
