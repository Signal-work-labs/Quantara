"""Alerts and digests by email: the per-user switch and delivery through notify_user."""

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.core.config import settings
from app.models.user import User
from app.services import notify


async def _headers(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_plain_text_turns_slack_markup_into_email_text():
    text = "*ITC* is below 400 (now 395) <https://x.test/research/ITC.NS|Open ITC>\nSee <https://x.test/plan>"
    assert notify.plain_text(text) == "ITC is below 400 (now 395) Open ITC (https://x.test/research/ITC.NS)\nSee https://x.test/plan"
    assert notify.plain_text("5 * 3 = 15") == "5 * 3 = 15"


@pytest.mark.asyncio
async def test_switch_needs_smtp_and_shows_on_profile(client: AsyncClient, monkeypatch):
    headers = await _headers(client)
    monkeypatch.setattr(settings, "smtp_host", None)
    refused = await client.put("/api/v1/users/email-alerts", headers=headers, json={"enabled": True})
    assert refused.status_code == 409
    assert (await client.get("/api/v1/users/me", headers=headers)).json()["email_available"] is False

    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from", "Quantara <no-reply@example.com>")
    on = await client.put("/api/v1/users/email-alerts", headers=headers, json={"enabled": True})
    assert on.status_code == 200 and on.json() == {"email_alerts": True}
    me = (await client.get("/api/v1/users/me", headers=headers)).json()
    assert me["email_alerts"] is True and me["email_available"] is True


@pytest.mark.asyncio
async def test_notify_user_emails_only_opted_in_active_users(client: AsyncClient, db_session, monkeypatch):
    await _headers(client)  # creates the test user
    user = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    sent: list[tuple[str, str, str]] = []
    slacked: list[int | None] = []

    async def fake_email(to: str, subject: str, body: str) -> bool:
        sent.append((to, subject, body))
        return True

    async def fake_slack(text: str, user_id: int | None = None) -> bool:
        slacked.append(user_id)
        return True

    monkeypatch.setattr(notify, "send_email", fake_email)
    monkeypatch.setattr(notify, "notify_slack", fake_slack)
    monkeypatch.setattr(settings, "slack_bot_token", None)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from", "Quantara <no-reply@example.com>")

    assert await notify.notify_user(db_session, user.id, "Subject", "*hi*") is False  # not opted in
    assert user.id not in await notify.alert_user_ids(db_session)

    user.email_alerts = True
    await db_session.commit()
    assert user.id in await notify.alert_user_ids(db_session)
    assert await notify.notify_user(db_session, user.id, "Quantara price alert", "*hi*") is True
    assert sent[0][:2] == ("test@quantara.com", "Quantara price alert")
    assert sent[0][2].startswith("hi\n") and "Settings, Email alerts" in sent[0][2]
    assert slacked == []  # not Slack-linked

    monkeypatch.setattr(settings, "slack_bot_token", "x")
    monkeypatch.setattr(settings, "slack_users", f"UEXAMPLE:{user.id}")
    assert await notify.notify_user(db_session, user.id, "S", "hi") is True
    assert slacked == [user.id] and len(sent) == 2  # both, since both are on

    monkeypatch.setattr(settings, "smtp_host", None)  # SMTP removed: email-only users drop out
    monkeypatch.setattr(settings, "slack_bot_token", None)
    assert user.id not in await notify.alert_user_ids(db_session)

    user.is_active = False
    await db_session.commit()
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    assert user.id not in await notify.alert_user_ids(db_session)
    assert await notify.notify_user(db_session, user.id, "S", "hi") is False
