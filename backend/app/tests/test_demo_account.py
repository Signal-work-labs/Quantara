"""The shared demo account: one click in, sample data, and nothing a visitor does can change it or see others."""

from datetime import date

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.core.config import settings
from app.models.mutual_fund import MutualFund
from app.models.portfolio import Portfolio
from app.models.shared_chat import SharedChat
from app.models.stock import Stock
from app.models.user import User
from app.services.demo import seed_demo

DEMO = "demo@example.com"


@pytest.fixture
async def demo(db_session, monkeypatch):
    monkeypatch.setattr(settings, "demo_email", DEMO)
    db_session.add_all([Stock(ticker="TCS.NS", name="Example IT", price=4000), Stock(ticker="ITC.NS", name="Example FMCG", price=400),
                        Stock(ticker="INFY.NS", name="Example unpriced"),
                        MutualFund(scheme_code=990001, name="Example Nifty 50 Index Fund - Direct Plan - Growth", nav=200, nav_date=date.today())])
    await db_session.commit()
    return await seed_demo(db_session, DEMO)


async def _enter(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/demo")
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


@pytest.mark.asyncio
async def test_off_unless_configured(client: AsyncClient, monkeypatch):
    monkeypatch.setattr(settings, "demo_email", "")
    assert (await client.post("/api/v1/auth/demo")).status_code == 404


@pytest.mark.asyncio
async def test_seed_is_repeatable_and_skips_untracked_names(db_session, demo):
    await seed_demo(db_session, DEMO)  # a reset replaces, never doubles
    portfolios = (await db_session.execute(select(Portfolio).where(Portfolio.user_id == demo.id))).scalars().all()
    core = next(p for p in portfolios if p.name == "Long-term core")
    assert len(portfolios) == 2 and sorted(p.ticker for p in core.positions) == ["ITC.NS", "TCS.NS"]
    assert abs(sum(p.weight for p in core.positions) - 1) < 1e-9
    assert {p.ticker: p.cost_basis for p in core.positions} == {"TCS.NS": 4240, "ITC.NS": 340}  # from today's price


@pytest.mark.asyncio
async def test_visitors_read_but_cannot_change_anything(client: AsyncClient, demo):
    headers = await _enter(client)
    me = (await client.get("/api/v1/users/me", headers=headers)).json()
    assert me["is_demo"] is True and me["risk_level"] == "Moderate"
    names = {p["name"] for p in (await client.get("/api/v1/portfolio/", headers=headers)).json()["portfolios"]}
    assert names == {"Long-term core", "Mutual funds"}
    for method, path, body in (
        ("post", "/api/v1/portfolio/", {"name": "mine", "initial_investment": 1}),
        ("post", "/api/v1/watchlist/", {"ticker": "TCS.NS"}),
        ("post", "/api/v1/users/risk-profile", {"risk_level": "Aggressive"}),
        ("delete", "/api/v1/users/me", {"password": "x"}),
        ("post", "/api/v1/auth/change-password", {"current_password": "x", "new_password": "y" * 12}),
    ):
        resp = await client.request(method.upper(), path, headers=headers, json=body)
        assert resp.status_code == 403 and "demo" in resp.json()["detail"], path
    assert (await client.post("/api/v1/watchlist/alerts/seen", headers=headers)).status_code == 204
    # working something out isn't a change: the simulation and insurance calculators run for the demo
    sim = await client.post("/api/v1/portfolio/simulate", headers=headers, json={})
    assert sim.status_code != 403, sim.text
    life = await client.post("/api/v1/protection/calculators/life", headers=headers, json={})
    assert life.status_code != 403, life.text


@pytest.mark.asyncio
async def test_demo_sees_no_other_users_chats_and_logout_keeps_others_in(client: AsyncClient, db_session, demo):
    other = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    db_session.add(SharedChat(user_id=other.id, token="someone-shared", messages=[{"role": "user", "content": "q"}], listed=True))
    await db_session.commit()
    headers = await _enter(client)
    assert (await client.get("/api/v1/chat/gallery", headers=headers)).json() == []
    assert (await client.get("/api/v1/chat/shared/someone-shared", headers=headers)).status_code == 404

    async with AsyncClient(transport=client._transport, base_url=client.base_url) as leaving:  # another browser
        await _enter(leaving)
        assert (await leaving.post("/api/v1/auth/logout")).status_code == 204
    assert (await client.get("/api/v1/users/me", headers=headers)).status_code == 200  # still in
