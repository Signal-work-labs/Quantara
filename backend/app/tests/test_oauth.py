"""OAuth sign-in for the MCP server: discovery, registration, consent, PKCE, tokens and refresh."""

import base64
import hashlib
import secrets
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import select, update

from app.core.clock import utcnow
from app.core.config import settings
from app.models.api_token import ApiToken

REDIRECT = "https://claude.example/api/mcp/auth_callback"


@pytest.fixture(autouse=True)
async def fresh_limits():
    redis = Redis.from_url(settings.redis_url)
    for key in await redis.keys("ratelimit:oauth-register:*"):
        await redis.delete(key)
    await redis.aclose()


async def _headers(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


async def _register(client: AsyncClient) -> str:
    resp = await client.post("/api/v1/oauth/register", json={"client_name": "Claude", "redirect_uris": [REDIRECT]})
    assert resp.status_code == 201, resp.text
    return resp.json()["client_id"]


async def _authorize(client: AsyncClient, client_id: str, challenge: str, **extra) -> str:
    resp = await client.get("/api/v1/oauth/authorize", params={
        "client_id": client_id, "redirect_uri": REDIRECT, "response_type": "code", "code_challenge": challenge,
        "code_challenge_method": "S256", "state": "xyz", **extra})
    assert resp.status_code == 302, resp.text
    location = resp.headers["location"]
    assert location.startswith(f"{settings.frontend_url.rstrip('/')}/oauth/consent?request=")
    return parse_qs(urlsplit(location).query)["request"][0]


async def _approve(client: AsyncClient, headers: dict, request_id: str, approve: bool = True) -> dict:
    resp = await client.post(f"/api/v1/oauth/requests/{request_id}", headers=headers, json={"approve": approve})
    assert resp.status_code == 200, resp.text
    redirect = resp.json()["redirect"]
    assert redirect.startswith(REDIRECT + "?")
    return {k: v[0] for k, v in parse_qs(urlsplit(redirect).query).items()}


@pytest.mark.asyncio
async def test_discovery_points_clients_to_sign_in(client: AsyncClient):
    base = settings.frontend_url.rstrip("/")
    unauthorized = await client.post("/api/v1/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert unauthorized.status_code == 401
    meta_url = f"{base}/.well-known/oauth-protected-resource/api/v1/mcp"
    assert unauthorized.headers["www-authenticate"] == f'Bearer resource_metadata="{meta_url}"'

    resource = (await client.get("/.well-known/oauth-protected-resource/api/v1/mcp")).json()
    assert resource["resource"] == f"{base}/api/v1/mcp" and resource["authorization_servers"] == [base]
    server = (await client.get("/.well-known/oauth-authorization-server")).json()
    assert server["issuer"] == base and server["code_challenge_methods_supported"] == ["S256"]
    assert server["registration_endpoint"] == f"{base}/api/v1/oauth/register"


@pytest.mark.asyncio
async def test_registration_checks_redirects(client: AsyncClient):
    for bad in ([], ["http://evil.example/cb"], ["https://x.example/cb#frag"], ["javascript:alert(1)"]):
        resp = await client.post("/api/v1/oauth/register", json={"redirect_uris": bad})
        assert resp.status_code == 400, bad
    secret = await client.post("/api/v1/oauth/register", json={
        "redirect_uris": [REDIRECT], "token_endpoint_auth_method": "client_secret_basic"})
    assert secret.status_code == 400
    local = await client.post("/api/v1/oauth/register", json={"redirect_uris": ["http://127.0.0.1:33418/callback"]})
    assert local.status_code == 201 and local.json()["client_name"] == "127.0.0.1"


@pytest.mark.asyncio
async def test_authorize_refuses_bad_links_without_redirecting(client: AsyncClient):
    client_id = await _register(client)
    _, challenge = _pkce()
    unknown = await client.get("/api/v1/oauth/authorize", params={"client_id": "nope", "redirect_uri": REDIRECT})
    assert unknown.status_code == 400 and "location" not in unknown.headers
    elsewhere = await client.get("/api/v1/oauth/authorize", params={
        "client_id": client_id, "redirect_uri": "https://evil.example/cb", "response_type": "code",
        "code_challenge": challenge, "code_challenge_method": "S256"})
    assert elsewhere.status_code == 400 and "location" not in elsewhere.headers
    no_pkce = await client.get("/api/v1/oauth/authorize", params={
        "client_id": client_id, "redirect_uri": REDIRECT, "response_type": "code", "state": "s"})
    assert no_pkce.status_code == 302 and "error=invalid_request" in no_pkce.headers["location"]
    other_resource = await client.get("/api/v1/oauth/authorize", params={
        "client_id": client_id, "redirect_uri": REDIRECT, "response_type": "code", "code_challenge": challenge,
        "code_challenge_method": "S256", "resource": "https://other.example/mcp"})
    assert "error=invalid_target" in other_resource.headers["location"]


@pytest.mark.asyncio
async def test_full_sign_in_then_mcp_then_refresh(client: AsyncClient, db_session):
    headers = await _headers(client)
    client_id = await _register(client)
    verifier, challenge = _pkce()
    request_id = await _authorize(client, client_id, challenge, resource=f"{settings.frontend_url.rstrip('/')}/api/v1/mcp")

    assert (await client.get(f"/api/v1/oauth/requests/{request_id}")).status_code in (401, 403)  # needs sign-in
    shown = (await client.get(f"/api/v1/oauth/requests/{request_id}", headers=headers)).json()
    assert shown == {"app": "Claude", "redirect_host": "claude.example"}
    answer = await _approve(client, headers, request_id)
    assert answer["state"] == "xyz" and answer["iss"] == settings.frontend_url.rstrip("/")
    code = answer["code"]

    form = {"grant_type": "authorization_code", "client_id": client_id, "code": code, "redirect_uri": REDIRECT}
    wrong = await client.post("/api/v1/oauth/token", data={**form, "code_verifier": _pkce()[0]})
    assert wrong.status_code == 400 and wrong.json()["error"] == "invalid_grant"  # and that burned the code
    request_id = await _authorize(client, client_id, challenge)
    code = (await _approve(client, headers, request_id))["code"]
    form["code"] = code
    issued = await client.post("/api/v1/oauth/token", data={**form, "code_verifier": verifier})
    assert issued.status_code == 200, issued.text
    tokens = issued.json()
    assert tokens["token_type"] == "Bearer" and tokens["expires_in"] == 3600
    again = await client.post("/api/v1/oauth/token", data={**form, "code_verifier": verifier})
    assert again.json()["error"] == "invalid_grant"  # a code works once

    auth = {"Authorization": f"Bearer {tokens['access_token']}"}
    ping = await client.post("/api/v1/mcp", headers=auth, json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert ping.status_code == 200
    listed = (await client.get("/api/v1/mcp/tokens", headers=headers)).json()
    assert [(t["name"], t["app"]) for t in listed] == [("Claude", True)]

    refreshed = await client.post("/api/v1/oauth/token", data={
        "grant_type": "refresh_token", "client_id": client_id, "refresh_token": tokens["refresh_token"]})
    assert refreshed.status_code == 200
    new = refreshed.json()
    assert new["access_token"] != tokens["access_token"]
    reused = await client.post("/api/v1/oauth/token", data={
        "grant_type": "refresh_token", "client_id": client_id, "refresh_token": tokens["refresh_token"]})
    assert reused.json()["error"] == "invalid_grant"  # rotated
    assert (await client.post("/api/v1/mcp", headers=auth, json={"jsonrpc": "2.0", "id": 2, "method": "ping"})).status_code == 401

    new_auth = {"Authorization": f"Bearer {new['access_token']}"}
    await db_session.execute(update(ApiToken).values(expires_at=utcnow() - timedelta(seconds=1)))
    await db_session.commit()
    expired = await client.post("/api/v1/mcp", headers=new_auth, json={"jsonrpc": "2.0", "id": 3, "method": "ping"})
    assert expired.status_code == 401

    # Signing in again replaces the old grant instead of adding a second row
    request_id = await _authorize(client, client_id, challenge)
    code = (await _approve(client, headers, request_id))["code"]
    await client.post("/api/v1/oauth/token", data={**form, "code": code, "code_verifier": verifier})
    assert len((await db_session.execute(select(ApiToken))).scalars().all()) == 1


@pytest.mark.asyncio
async def test_declining_sends_access_denied_and_ends_the_request(client: AsyncClient):
    headers = await _headers(client)
    client_id = await _register(client)
    request_id = await _authorize(client, client_id, _pkce()[1])
    answer = await _approve(client, headers, request_id, approve=False)
    assert answer["error"] == "access_denied" and "code" not in answer and answer["state"] == "xyz"
    gone = await client.post(f"/api/v1/oauth/requests/{request_id}", headers=headers, json={"approve": True})
    assert gone.status_code == 404
