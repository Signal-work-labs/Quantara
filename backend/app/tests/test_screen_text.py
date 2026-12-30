import pytest
from sqlalchemy import update

from app.models.user import User


async def _headers(client):
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


@pytest.mark.asyncio
async def test_a_screen_in_words_comes_back_as_a_checked_formula(client, db_session, monkeypatch):
    from app.services import screen_text

    replies: list[dict | None] = []

    async def fake(text, fields, sorts, api_key):
        assert "roe" in fields and "pe" in sorts and "strength" in sorts  # the real field and sort names
        return replies.pop(0)

    monkeypatch.setattr(screen_text, "formula_from_text", fake)
    headers = await _headers(client)
    ask = lambda: client.post("/api/v1/stocks/screen-from-text", headers=headers, json={"text": "cheap profitable firms"})  # noqa: E731

    replies.append({"formula": "roe > 15 and pe < 20", "sort": "-roe", "explanation": "ROE above 15%, P/E under 20."})
    r = await ask()
    assert r.status_code == 200 and r.json() == {"formula": "roe > 15 and pe < 20", "sort": "-roe",
                                                 "explanation": "ROE above 15%, P/E under 20."}

    # A made-up field never reaches the search, and an unknown sort is dropped
    replies.append({"formula": "moat_score > 5", "sort": None, "explanation": ""})
    assert (await ask()).status_code == 422
    replies.append({"formula": "roe > 15", "sort": "-drop_table", "explanation": ""})
    assert (await ask()).json()["sort"] is None
    replies.append(None)
    assert (await ask()).status_code == 502

    # An AI feature: free plans don't get it
    await db_session.execute(update(User).values(plan="free"))
    await db_session.commit()
    assert (await ask()).status_code == 403
