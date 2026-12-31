"""Sign in with Google: allowlisted, verified emails only; state, nonce and PKCE are checked; 2FA is never skipped."""

import base64
import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app.api.v1 import google_auth
from app.core.config import settings
from app.models.access_request import AccessRequest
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


async def _turn_on_two_factor(client):
    """Two-factor login on for the test user, through the API: (authenticator, recovery codes)."""
    import pyotp

    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    totp = pyotp.TOTP((await client.post("/api/v1/auth/2fa/setup", headers=headers)).json()["secret"])
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    enabled = await client.post("/api/v1/auth/2fa/enable", json={"code": totp.now()}, headers=headers)
    assert enabled.status_code == 200
    client.cookies.clear()  # signed out again
    return totp, enabled.json()["recovery_codes"]


@pytest.mark.asyncio
async def test_two_factor_accounts_still_need_their_code(client, second_browser, google):
    totp, _ = await _turn_on_two_factor(client)
    assert (await _sign_in(client, google, email="test@quantara.com"))[1] == "code"
    assert (await client.post("/api/v1/auth/refresh")).status_code == 401  # Google alone gave no session
    # The ticket belongs to this browser
    assert (await second_browser.post("/api/v1/auth/google/verify", json={"code": "123456"})).status_code == 401
    wrong = await client.post("/api/v1/auth/google/verify", json={"code": "000000"})
    assert wrong.status_code == 401 and wrong.json()["detail"] == "Invalid two-factor code"
    ok = await client.post("/api/v1/auth/google/verify", json={"code": totp.at(time.time() + totp.interval)})
    assert ok.status_code == 200 and ok.json()["access_token"]
    assert (await client.post("/api/v1/auth/refresh")).status_code == 200
    # Used once
    client.cookies.set(google_auth.CODE_COOKIE, "replayed", path="/api/v1/auth/google")
    assert (await client.post("/api/v1/auth/google/verify", json={"code": "000000"})).status_code == 401


@pytest.mark.asyncio
async def test_a_recovery_code_works_and_wrong_codes_run_out(client, google, monkeypatch):
    monkeypatch.setattr(settings, "login_rate_limit_per_minute", 100)  # the per-minute limit is tested elsewhere
    _, recovery = await _turn_on_two_factor(client)
    await _sign_in(client, google, email="test@quantara.com")
    for _ in range(google_auth.CODE_TRIES):
        assert (await client.post("/api/v1/auth/google/verify", json={"code": "000000"})).status_code == 401
    # Out of tries: even a right code needs a fresh Google sign-in
    spent = await client.post("/api/v1/auth/google/verify", json={"code": recovery[0]})
    assert spent.status_code == 401 and "expired" in spent.json()["detail"]
    await _sign_in(client, google, email="test@quantara.com")
    assert (await client.post("/api/v1/auth/google/verify", json={"code": recovery[0]})).status_code == 200


@pytest.mark.asyncio
async def test_an_approved_access_request_may_sign_in_but_a_pending_one_may_not(client, db_session, google, monkeypatch):
    monkeypatch.setattr(settings, "google_allowed_emails", frozenset())  # nobody added by hand
    db_session.add_all([AccessRequest(email="approved@example.com", status="approved"),
                        AccessRequest(email="waiting@example.com", status="pending"),
                        AccessRequest(email="declined@example.com", status="declined")])
    await db_session.commit()
    assert (await client.get("/api/v1/auth/google/enabled")).json() == {"enabled": True}
    assert (await _sign_in(client, google, email="Approved@Example.com"))[1] == "done"
    assert (await db_session.execute(select(User).where(User.email == "approved@example.com"))).scalar_one()
    for email in ("waiting@example.com", "declined@example.com", "stranger@example.com"):
        assert (await _sign_in(client, google, email=email))[1] == "not_allowed"
