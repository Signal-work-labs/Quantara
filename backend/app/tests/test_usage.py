"""Page visits are counted by page name only, and only admins can read the counts."""

import pytest
from httpx import AsyncClient

from app.core.config import settings


async def _headers(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


@pytest.mark.asyncio
async def test_page_views_are_counted_per_page_and_person(client, monkeypatch):
    headers = await _headers(client)
    for page in ("research/:id", "research/:id", "portfolios"):
        assert (await client.post("/api/v1/usage/view", json={"page": page}, headers=headers)).status_code == 204
    # A real path or a ticker is refused, so nothing but page names is ever stored
    for bad in ("research/ITC.NS", "/portfolios", "a" * 31):
        assert (await client.post("/api/v1/usage/view", json={"page": bad}, headers=headers)).status_code == 422

    monkeypatch.setattr(settings, "admin_emails", "someone@example.com")
    assert (await client.get("/api/v1/usage", headers=headers)).status_code == 403

    monkeypatch.setattr(settings, "admin_emails", "test@quantara.com")
    report = (await client.get("/api/v1/usage?days=7", headers=headers)).json()
    assert report == {"days": 7, "pages": [{"page": "research/:id", "visits": 2, "people": 1},
                                          {"page": "portfolios", "visits": 1, "people": 1}]}
