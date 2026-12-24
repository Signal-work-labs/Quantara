"""MCP server: personal access tokens and the JSON-RPC endpoint."""

import json

import pytest
from httpx import AsyncClient

from app.api.v1 import mcp
from app.core.clock import utcnow
from app.models.stock import Stock


async def _headers(client: AsyncClient) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


async def _token(client: AsyncClient, headers: dict, name: str = "Claude") -> str:
    resp = await client.post("/api/v1/mcp/tokens", headers=headers, json={"name": name, "password": "password"})
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _rpc(method: str, params: dict | None = None, id_: int = 1) -> dict:
    return {"jsonrpc": "2.0", "id": id_, "method": method, "params": params or {}}


@pytest.mark.asyncio
async def test_tokens_need_the_password_are_shown_once_and_can_be_deleted(client: AsyncClient):
    headers = await _headers(client)
    wrong = await client.post("/api/v1/mcp/tokens", headers=headers, json={"name": "x", "password": "nope"})
    assert wrong.status_code == 400

    token = await _token(client, headers)
    assert token.startswith("qt_") and len(token) > 40
    listed = (await client.get("/api/v1/mcp/tokens", headers=headers)).json()
    assert [t["name"] for t in listed] == ["Claude"] and "token" not in listed[0]
    assert token.startswith(listed[0]["prefix"])

    for i in range(mcp.MAX_TOKENS - 1):
        await _token(client, headers, f"t{i}")
    full = await client.post("/api/v1/mcp/tokens", headers=headers, json={"name": "one more", "password": "password"})
    assert full.status_code == 409

    gone = await client.delete(f"/api/v1/mcp/tokens/{listed[0]['id']}", headers=headers)
    assert gone.status_code == 204
    refused = await client.post("/api/v1/mcp", headers={"Authorization": f"Bearer {token}"}, json=_rpc("ping"))
    assert refused.status_code == 401
    assert (await client.delete(f"/api/v1/mcp/tokens/{listed[0]['id']}", headers=headers)).status_code == 404


@pytest.mark.asyncio
async def test_endpoint_needs_a_token_not_a_browser_session(client: AsyncClient):
    headers = await _headers(client)
    assert (await client.post("/api/v1/mcp", json=_rpc("ping"))).status_code == 401
    assert (await client.post("/api/v1/mcp", headers=headers, json=_rpc("ping"))).status_code == 401  # a JWT isn't a token
    bad = {"Authorization": "Bearer qt_not-a-real-token"}
    assert (await client.post("/api/v1/mcp", headers=bad, json=_rpc("ping"))).status_code == 401

    auth = {"Authorization": f"Bearer {await _token(client, headers)}"}
    foreign = await client.post("/api/v1/mcp", headers={**auth, "Origin": "https://evil.example"}, json=_rpc("ping"))
    assert foreign.status_code == 403


@pytest.mark.asyncio
async def test_handshake_tool_list_and_calls(client: AsyncClient, db_session):
    db_session.add_all([
        Stock(ticker="ITC.NS", name="ITC Ltd", price=400.0, roe_pct=25, pe_ratio=24, price_updated_at=utcnow()),
        Stock(ticker="ZED.NS", name="Zed Ltd", price=50.0, roe_pct=5, pe_ratio=60, price_updated_at=utcnow()),
    ])
    await db_session.commit()
    headers = await _headers(client)
    auth = {"Authorization": f"Bearer {await _token(client, headers)}"}

    init = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("initialize", {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}))).json()
    assert init["result"]["protocolVersion"] == "2025-06-18"
    assert init["result"]["capabilities"] == {"tools": {}} and init["result"]["serverInfo"]["name"] == "quantara"
    unknown_version = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("initialize", {"protocolVersion": "1999-01-01"}))).json()
    assert unknown_version["result"]["protocolVersion"] == mcp.PROTOCOL_VERSIONS[0]

    note = await client.post("/api/v1/mcp", headers=auth, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert note.status_code == 202

    tools = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("tools/list"))).json()["result"]["tools"]
    names = {t["name"] for t in tools}
    assert {"stock_snapshot", "screen_stocks", "my_holdings"} <= names
    assert not names & {"propose_change", "apply_change", "discard_changes"}  # read-only
    assert all(t["inputSchema"]["type"] == "object" for t in tools)

    call = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("tools/call", {
        "name": "screen_stocks", "arguments": {"formula": "roe > 15 and pe < 30"}}))).json()["result"]
    found = json.loads(call["content"][0]["text"])
    assert call["isError"] is False and [s["ticker"] for s in found["stocks"]] == ["ITC.NS"]

    mistake = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("tools/call", {
        "name": "screen_stocks", "arguments": {"formula": "roe >"}}))).json()["result"]
    assert mistake["isError"] is True and "error" in json.loads(mistake["content"][0]["text"])

    holdings = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("tools/call", {
        "name": "my_holdings", "arguments": {}}))).json()["result"]
    assert "portfolios" in json.loads(holdings["content"][0]["text"])

    writes = (await client.post("/api/v1/mcp", headers=auth, json=_rpc("tools/call", {
        "name": "apply_change", "arguments": {}}))).json()
    assert writes["error"]["code"] == -32602
    assert (await client.post("/api/v1/mcp", headers=auth, json=_rpc("resources/list"))).json()["error"]["code"] == -32601
    assert (await client.post("/api/v1/mcp", headers=auth, content=b"{not json")).json()["error"]["code"] == -32700

    used = (await client.get("/api/v1/mcp/tokens", headers=headers)).json()
    assert used[0]["last_used_at"] is not None


@pytest.mark.asyncio
async def test_password_change_revokes_tokens(client: AsyncClient):
    headers = await _headers(client)
    auth = {"Authorization": f"Bearer {await _token(client, headers)}"}
    assert (await client.post("/api/v1/mcp", headers=auth, json=_rpc("ping"))).status_code == 200
    changed = await client.post("/api/v1/auth/change-password", headers=headers,
                                json={"current_password": "password", "new_password": "a-new-long-password-1"})
    assert changed.status_code in (200, 204), changed.text
    assert (await client.post("/api/v1/mcp", headers=auth, json=_rpc("ping"))).status_code == 401
