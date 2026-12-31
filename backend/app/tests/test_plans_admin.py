"""Plans gate premium features; anyone can ask for access; admins approve requests and set plans."""

import pytest
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import select

from app.core.config import settings
from app.models.access_request import AccessRequest
from app.models.user import User
from app.services import notify
from app.services.invites import take_invite


async def _headers(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


async def _set_plan(db_session, plan: str) -> None:
    user = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    user.plan = plan
    await db_session.commit()


@pytest.mark.asyncio
async def test_free_users_get_no_premium_features(client: AsyncClient, db_session, monkeypatch):
    await _set_plan(db_session, "free")
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from", "no-reply@example.com")
    headers = await _headers(client)
    me = (await client.get("/api/v1/users/me", headers=headers)).json()
    assert me["plan"] == "free" and me["features"] == [] and me["is_admin"] is False
    chat = {"messages": [{"role": "user", "content": "hi"}]}
    assert (await client.post("/api/v1/chat/", json=chat, headers=headers)).status_code == 403
    assert (await client.post("/api/v1/chat/stream", json=chat, headers=headers)).status_code == 403
    token = {"name": "laptop", "password": "password"}
    assert (await client.post("/api/v1/mcp/tokens", json=token, headers=headers)).status_code == 403
    assert (await client.put("/api/v1/users/email-alerts", json={"enabled": True}, headers=headers)).status_code == 403
    assert (await client.put("/api/v1/users/email-alerts", json={"enabled": False}, headers=headers)).status_code == 200


@pytest.mark.asyncio
async def test_a_downgrade_stops_mcp_tokens_and_alert_emails(client: AsyncClient, db_session, monkeypatch):
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from", "no-reply@example.com")
    headers = await _headers(client)
    made = await client.post("/api/v1/mcp/tokens", json={"name": "laptop", "password": "password"}, headers=headers)
    assert made.status_code == 201
    mcp = {"Authorization": f"Bearer {made.json()['token']}"}
    ping = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    assert (await client.post("/api/v1/mcp", json=ping, headers=mcp)).status_code == 200
    user = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    user.email_alerts = True
    await _set_plan(db_session, "free")
    assert (await client.post("/api/v1/mcp", json=ping, headers=mcp)).status_code == 403
    assert user.id not in await notify.alert_user_ids(db_session)


@pytest.mark.asyncio
async def test_request_access_is_stored_once_and_reply_never_reveals_accounts(client: AsyncClient, db_session):
    replies = [await client.post("/api/v1/auth/request-access", json={"email": e, "note": "a friend"})
               for e in ("New@Example.com", "new@example.com", "test@quantara.com")]
    assert {r.status_code for r in replies} == {202} and len({r.text for r in replies}) == 1
    rows = (await db_session.execute(select(AccessRequest))).scalars().all()
    assert [(r.email, r.status) for r in rows] == [("new@example.com", "pending")]


@pytest.mark.asyncio
async def test_only_admins_approve_requests_and_set_plans(client: AsyncClient, db_session, monkeypatch):
    headers = await _headers(client)
    assert (await client.get("/api/v1/admin/requests", headers=headers)).status_code == 403
    monkeypatch.setattr(settings, "admin_emails", "someone@example.com, TEST@quantara.com")
    assert (await client.get("/api/v1/users/me", headers=headers)).json()["is_admin"] is True

    await client.post("/api/v1/auth/request-access", json={"email": "a@example.com"})
    await client.post("/api/v1/auth/request-access", json={"email": "b@example.com"})
    pending = (await client.get("/api/v1/admin/requests", headers=headers)).json()
    assert [r["email"] for r in pending] == ["a@example.com", "b@example.com"]

    approved = (await client.post(f"/api/v1/admin/requests/{pending[0]['id']}/approve", headers=headers)).json()
    assert approved["emailed"] is False  # no SMTP in tests: the admin copies the link
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        assert await take_invite(redis, approved["link"].split("invite=")[1])
    finally:
        await redis.aclose()
    assert (await client.post(f"/api/v1/admin/requests/{pending[0]['id']}/approve", headers=headers)).status_code == 404
    assert (await client.post(f"/api/v1/admin/requests/{pending[1]['id']}/decline", headers=headers)).status_code == 204
    assert (await client.get("/api/v1/admin/requests", headers=headers)).json() == []

    users = (await client.get("/api/v1/admin/users", headers=headers)).json()
    me = next(u for u in users if u["email"] == "test@quantara.com")
    changed = await client.put(f"/api/v1/admin/users/{me['id']}/plan", json={"plan": "free"}, headers=headers)
    assert changed.json()["plan"] == "free"
    assert (await client.get("/api/v1/users/me", headers=headers)).json()["features"] == []
    bad = await client.put(f"/api/v1/admin/users/{me['id']}/plan", json={"plan": "gold"}, headers=headers)
    assert bad.status_code == 422


@pytest.mark.asyncio
async def test_an_admin_can_add_someone_who_never_asked(client: AsyncClient, db_session, monkeypatch):
    headers = await _headers(client)
    assert (await client.post("/api/v1/admin/access", json={"email": "new@example.com"}, headers=headers)).status_code == 403
    monkeypatch.setattr(settings, "admin_emails", "test@quantara.com")
    await client.post("/api/v1/auth/request-access", json={"email": "asked@example.com"})

    for email in ("New@Example.com", "asked@example.com"):
        added = await client.post("/api/v1/admin/access", json={"email": email}, headers=headers)
        assert added.status_code == 200 and "invite=" in added.json()["link"]
    rows = (await db_session.execute(select(AccessRequest.email, AccessRequest.status).order_by(AccessRequest.email))).all()
    assert rows == [("asked@example.com", "approved"), ("new@example.com", "approved")]  # the pending one was reused
    assert (await client.get("/api/v1/admin/requests", headers=headers)).json() == []

    taken = await client.post("/api/v1/admin/access", json={"email": "test@quantara.com"}, headers=headers)
    assert taken.status_code == 409
    assert (await client.post("/api/v1/admin/access", json={"email": "not-an-email"}, headers=headers)).status_code == 422
