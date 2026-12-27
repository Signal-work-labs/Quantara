"""Event reminders: set from the Events page, due the afternoon before, then in the bell and sent once."""

from datetime import date, datetime, timedelta

import pytest
from httpx import AsyncClient

from app.services import event_alerts
from app.services.event_alerts import IST


async def _headers(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _body(event_date: date, **extra) -> dict:
    return {"ticker": "example.ns", "kind": "results", "event_date": event_date.isoformat(),
            "label": "EXAMPLE: results board meeting", **extra}


@pytest.mark.asyncio
async def test_set_list_and_remove(client: AsyncClient):
    headers = await _headers(client)
    soon = datetime.now(IST).date() + timedelta(days=3)
    made = await client.post("/api/v1/alerts/reminders/", headers=headers, json=_body(soon))
    assert made.status_code == 201 and made.json()["ticker"] == "EXAMPLE.NS" and made.json()["sent_at"] is None
    again = await client.post("/api/v1/alerts/reminders/", headers=headers, json=_body(soon))
    assert again.status_code == 409
    past = await client.post("/api/v1/alerts/reminders/", headers=headers, json=_body(soon - timedelta(days=10)))
    assert past.status_code == 400
    bad = await client.post("/api/v1/alerts/reminders/", headers=headers, json=_body(soon, kind="party"))
    assert bad.status_code == 422
    listed = await client.get("/api/v1/alerts/reminders/", headers=headers)
    assert [r["id"] for r in listed.json()] == [made.json()["id"]]
    assert (await client.delete(f"/api/v1/alerts/reminders/{made.json()['id']}", headers=headers)).status_code == 204
    assert (await client.delete(f"/api/v1/alerts/reminders/{made.json()['id']}", headers=headers)).status_code == 404
    assert (await client.get("/api/v1/alerts/reminders/", headers=headers)).json() == []


@pytest.mark.asyncio
async def test_due_the_afternoon_before_sent_once_and_in_the_bell(client: AsyncClient, db_session, monkeypatch):
    headers = await _headers(client)
    sent: list[tuple[str, str]] = []

    async def fake_notify(db, user_id, subject, text):
        sent.append((subject, text))
        return True

    monkeypatch.setattr(event_alerts, "notify_user", fake_notify)
    event_day = datetime.now(IST).date() + timedelta(days=2)
    await client.post("/api/v1/alerts/reminders/", headers=headers,
                      json=_body(event_day, ticker="NEWCO", kind="ipo", label="NEWCO IPO opens"))
    day_before = datetime.combine(event_day - timedelta(days=1), datetime.min.time(), IST)

    assert await event_alerts.send_due_reminders(db_session, day_before.replace(hour=15, minute=59)) == 0
    assert await event_alerts.send_due_reminders(db_session, day_before.replace(hour=16)) == 1
    assert await event_alerts.send_due_reminders(db_session, day_before.replace(hour=17)) == 0  # claimed once
    assert len(sent) == 1 and sent[0][0] == "Reminder: NEWCO IPO opens" and "tomorrow" in sent[0][1]
    assert "/ipos/NEWCO" in sent[0][1]

    bell = (await client.get("/api/v1/watchlist/alerts", headers=headers)).json()
    [entry] = [a for a in bell["alerts"] if a["kind"] == "reminder"]
    assert entry["link"] == "/ipos/NEWCO" and entry["message"].startswith("NEWCO IPO opens") and entry["unread"]
