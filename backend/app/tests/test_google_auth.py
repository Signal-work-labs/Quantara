"""Sign in with Google: allowlisted, verified emails only; state, nonce and PKCE are checked; 2FA is never skipped."""

import base64
import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app.api.v1 import google_auth
from app.core.config import settings
from app.models.user import User

ALLOWED = "friend@example.com"


def _id_token(**claims):
    body = {"iss": "https://accounts.google.com", "aud": "client-123", "exp": time.time() + 300,
            "email": ALLOWED, "email_verified": True, **claims}
    part = base64.urlsafe_b64encode(json.dumps(body).encode()).rstrip(b"=").decode()
    return f"e30.{part}.sig"


@pytest.fixture
def google(monkeypatch):
    monkeypatch.setattr(settings, "google_client_id", "client-123")
    monkeypatch.setattr(settings, "google_client_secret", "secret-456")
    monkeypatch.setattr(settings, "google_allowed_emails", frozenset({ALLOWED, "test@quantara.com"}))
    replies = {}

    async def fake_exchange(code, verifier):
        replies["verifier"] = verifier
        return {"id_token": _id_token(nonce=replies["nonce"], **replies.get("claims", {}))}

    monkeypatch.setattr(google_auth, "exchange_code", fake_exchange)
    return replies


async def _sign_in(client, replies, **claims):
    start = await client.get("/api/v1/auth/google/start")
    assert start.status_code == 303
    query = parse_qs(urlsplit(start.headers["location"]).query)
    replies["nonce"], replies["claims"] = query["nonce"][0], claims
    back = await client.get("/api/v1/auth/google/callback", params={"state": query["state"][0], "code": "c"})
    assert back.status_code == 303
    return query, parse_qs(urlsplit(back.headers["location"]).query)["google"][0]


@pytest.mark.asyncio
async def test_off_until_configured(client):
    assert (await client.get("/api/v1/auth/google/enabled")).json() == {"enabled": False}
    start = await client.get("/api/v1/auth/google/start")
    assert start.status_code == 303 and start.headers["location"].endswith("/login?google=unavailable")


@pytest.mark.asyncio
async def test_allowlisted_email_gets_an_account_and_a_session(client, db_session, google):
    query, result = await _sign_in(client, google)
    assert result == "done"
    assert query["code_challenge_method"] == ["S256"] and query["scope"] == ["openid email"]
    user = (await db_session.execute(select(User).where(User.email == ALLOWED))).scalar_one()
    refreshed = await client.post("/api/v1/auth/refresh")
    assert refreshed.status_code == 200
    me = await client.get("/api/v1/users/me",
                          headers={"Authorization": f"Bearer {refreshed.json()['access_token']}"})
    assert me.json()["id"] == user.id


@pytest.mark.asyncio
async def test_existing_account_signs_in(client, google):
    assert (await _sign_in(client, google, email="Test@Quantara.com"))[1] == "done"


@pytest.mark.asyncio
@pytest.mark.parametrize("claims,result", [
    ({"email": "stranger@example.com"}, "not_allowed"),
    ({"email_verified": False}, "failed"),
    ({"aud": "someone-else"}, "failed"),
    ({"iss": "https://evil.example"}, "failed"),
    ({"exp": time.time() - 10}, "failed"),
])
async def test_refuses_bad_or_unlisted_identities(client, db_session, google, claims, result):
    assert (await _sign_in(client, google, **claims))[1] == result
    assert (await client.post("/api/v1/auth/refresh")).status_code == 401
    emails = (await db_session.execute(select(User.email))).scalars().all()
    assert emails == ["test@quantara.com"]


@pytest.mark.asyncio
async def test_wrong_nonce_is_refused(client, google, monkeypatch):
    async def replayed(code, verifier):
        return {"id_token": _id_token(nonce="from-another-login")}

    monkeypatch.setattr(google_auth, "exchange_code", replayed)
    start = await client.get("/api/v1/auth/google/start")
    state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
    back = await client.get("/api/v1/auth/google/callback", params={"state": state, "code": "c"})
    assert back.headers["location"].endswith("google=failed")


@pytest.mark.asyncio
async def test_state_must_match_this_browser_and_works_once(client, second_browser, google):
    start = await client.get("/api/v1/auth/google/start")
    query = parse_qs(urlsplit(start.headers["location"]).query)
    google["nonce"] = query["nonce"][0]
    params = {"state": query["state"][0], "code": "c"}
    # Another browser can't finish this sign-in (login CSRF)
    other = await second_browser.get("/api/v1/auth/google/callback", params=params)
    assert other.headers["location"].endswith("google=expired")
    assert (await client.get("/api/v1/auth/google/callback", params=params)).headers["location"].endswith("google=done")
    client.cookies.set(google_auth.STATE_COOKIE, params["state"], path="/api/v1/auth/google")
    again = await client.get("/api/v1/auth/google/callback", params=params)
    assert again.headers["location"].endswith("google=expired")


@pytest.mark.asyncio
async def test_two_factor_accounts_keep_using_their_code(client, db_session, google):
    user = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    user.totp_enabled = True
    await db_session.commit()
    assert (await _sign_in(client, google, email="test@quantara.com"))[1] == "two_factor"
    assert (await client.post("/api/v1/auth/refresh")).status_code == 401
