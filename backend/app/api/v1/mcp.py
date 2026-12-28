"""MCP server: Claude, ChatGPT or any MCP client reads one user's Quantara data with a personal access token.

Streamable HTTP transport, JSON responses only (no SSE stream): POST /api/v1/mcp with `Authorization: Bearer qt_...`.
Every tool is read-only; the chat's tools that change portfolios or plans are not offered.
"""

import hashlib
import json
import secrets
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select

from app.api.v1.audit import create_audit_log
from app.api.v1.oauth import resource_metadata_url
from app.core.clock import utcnow
from app.core.config import settings
from app.core.dependencies import CurrentUser, DBSession, RedisClient, enforce_rate_limit, user_dict
from app.core.plans import PREMIUM_ONLY, plan_features, require_feature
from app.core.security import verify_password
from app.core.two_factor import verify_second_factor
from app.models.api_token import ApiToken
from app.models.user import User

router = APIRouter()

MAX_TOKENS = 5
CALLS_PER_MINUTE = 60
PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")  # newest first

INSTRUCTIONS = """Quantara is the user's own Indian and US stock research app. Tickers end in .NS (NSE) or .BO (BSE); \
US tickers have no suffix. Use find_ticker when a company name could mean several listings. Verdicts and research \
are the app's own analysis, not investment advice; say so when you pass them on."""


def _schema(properties: dict | None = None, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": properties or {}, **({"required": required} if required else {})}


SORTS = [f"{d}{f}" for f in ("market_cap", "pe", "roe", "roce", "return_1y", "dividend_yield") for d in ("", "-")]
TICKER = {"ticker": {"type": "string", "description": "e.g. ITC.NS, TCS.NS, AAPL"}}

TOOLS: list[dict[str, Any]] = [
    {"name": "find_ticker", "description": "Search NSE, BSE and US listings by company name or symbol.",
     "inputSchema": _schema({"query": {"type": "string"}}, ["query"])},
    {"name": "stock_snapshot",
     "description": "Everything Quantara shows for one stock: price and fundamentals, 1-month/1-year moves, risk "
                    "breakdown and stress scenarios, verdict, research report, recent signals, and segment and KPI "
                    "figures from recent earnings calls.",
     "inputSchema": _schema(TICKER, ["ticker"])},
    {"name": "live_price", "description": "A stock's price now, today's move and the time of the quote.",
     "inputSchema": _schema(TICKER, ["ticker"])},
    {"name": "screen_stocks",
     "description": "Stocks matching a formula over fundamentals and technicals, e.g. 'roe > 15 and pe < 25' or "
                    "'debt_to_equity < 0.5 and (roce > 20 or profit_cagr_3y > 15)'. Fields: pe, pb, roe, roce, "
                    "debt_to_equity, revenue_growth, profit_margin, dividend_yield, return_1y, revenue_cagr_3y, "
                    "profit_cagr_3y, promoter, rsi, market_cap_cr and more (the app's Filters sheet lists them all). "
                    "Indian stocks only for rupee fields.",
     "inputSchema": _schema({
         "formula": {"type": "string", "maxLength": 300},
         "market": {"type": "string", "enum": ["IN", "US"]},
         "sort": {"type": "string", "description": "a field, '-' first for highest first, e.g. -roe", "enum": SORTS},
         "limit": {"type": "integer", "minimum": 1, "maximum": 50},
     }, ["formula"])},
    {"name": "my_holdings",
     "description": "The user's watchlist and portfolios: every stock and mutual fund held, valued now, with gain or "
                    "loss so far and today's move.",
     "inputSchema": _schema()},
    {"name": "my_plan",
     "description": "The user's monthly plan: target asset mix against what they hold, SIP split and goals.",
     "inputSchema": _schema()},
    {"name": "my_cover", "description": "The user's life and health insurance cover against what they need.",
     "inputSchema": _schema()},
]
TOOL_NAMES = {t["name"] for t in TOOLS}


# --- Tokens (managed from the signed-in app) ---

class TokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    password: str = Field(min_length=1, max_length=128)
    code: str = Field(default="", max_length=16, description="Authenticator or recovery code, when two-factor is on")


class TokenOut(BaseModel):
    id: int
    name: str
    prefix: str
    created_at: datetime
    last_used_at: datetime | None
    app: bool = False  # an app that signed in by OAuth (claude.ai, ChatGPT), not a token made here


class TokenCreated(TokenOut):
    token: str  # shown once; only its hash is stored


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _out(t: ApiToken) -> dict:
    return {"id": t.id, "name": t.name, "prefix": t.prefix, "created_at": t.created_at, "last_used_at": t.last_used_at,
            "app": t.client_id is not None}


@router.get("/tokens", response_model=list[TokenOut])
async def list_tokens(current_user: CurrentUser, db: DBSession) -> list[dict]:
    rows = await db.execute(select(ApiToken).where(ApiToken.user_id == int(current_user["id"])).order_by(ApiToken.id))
    return [_out(t) for t in rows.scalars()]


@router.post("/tokens", response_model=TokenCreated, status_code=status.HTTP_201_CREATED)
async def create_token(body: TokenCreate, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> dict:
    """A new token, shown once; needs the password (and a code when two-factor login is on)."""
    require_feature(current_user, "mcp")
    user_id = int(current_user["id"])
    await enforce_rate_limit(redis, f"mcp-token:{user_id}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    user = await db.get(User, user_id)
    if not user or not verify_password(body.password, user.hashed_password) or (
        user.totp_enabled and not verify_second_factor(user, body.code)
    ):
        await create_audit_log(db, user_id=user_id, action="create_api_token", entity="api_token",
                               status="failure", error_message="Wrong password or code")
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Wrong password or code")
    count = await db.scalar(select(func.count()).select_from(ApiToken).where(
        ApiToken.user_id == user_id, ApiToken.client_id.is_(None)))
    if (count or 0) >= MAX_TOKENS:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"You can have {MAX_TOKENS} tokens; delete one first")
    token = "qt_" + secrets.token_urlsafe(32)
    row = ApiToken(user_id=user_id, name=body.name.strip(), token_hash=_hash(token), prefix=token[:10])
    db.add(row)
    await db.commit()
    await db.refresh(row)
    await create_audit_log(db, user_id=user_id, action="create_api_token", entity="api_token", entity_id=str(row.id))
    return {**_out(row), "token": token}


@router.delete("/tokens/{token_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_token(token_id: int, current_user: CurrentUser, db: DBSession) -> None:
    result = await db.execute(delete(ApiToken).where(ApiToken.id == token_id, ApiToken.user_id == int(current_user["id"])))
    if not result.rowcount:  # type: ignore[attr-defined]
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Token not found")
    await db.commit()
    await create_audit_log(db, user_id=int(current_user["id"]), action="delete_api_token", entity="api_token",
                           entity_id=str(token_id))


# --- The MCP endpoint ---

def _unauthorized() -> HTTPException:
    # resource_metadata tells an OAuth-capable client (claude.ai, ChatGPT) where to sign in (RFC 9728)
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="A Quantara access token is required",
                         headers={"WWW-Authenticate": f'Bearer resource_metadata="{resource_metadata_url()}"'})


async def _token_user(request: Request, db: DBSession) -> tuple[ApiToken, User]:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.startswith("qt_"):
        raise _unauthorized()
    found = (await db.execute(
        select(ApiToken, User).join(User, User.id == ApiToken.user_id).where(ApiToken.token_hash == _hash(token.strip()))
    )).first()
    if not found or not found[1].is_active or (found[0].expires_at and found[0].expires_at <= utcnow()):
        raise _unauthorized()
    if "mcp" not in plan_features(found[1].plan):  # tokens made before a downgrade stop working
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=PREMIUM_ONLY)
    from app.core.request_scope import bind_request_user

    await bind_request_user(db, found[1].id)
    return found[0], found[1]


def _rpc(id_: Any, result: Any = None, error: tuple[int, str] | None = None) -> JSONResponse:
    body: dict[str, Any] = {"jsonrpc": "2.0", "id": id_}
    if error:
        body["error"] = {"code": error[0], "message": error[1]}
    else:
        body["result"] = result
    return JSONResponse(body)


async def screen_stocks(args: dict, user: dict, db: Any) -> dict:
    from app.api.v1.research import search_stocks

    formula = str(args.get("formula") or "")[:300]
    sort = args.get("sort") if args.get("sort") in SORTS else None
    market = args.get("market") if args.get("market") in ("IN", "US") else None
    limit = max(1, min(int(args.get("limit") or 20), 50))
    try:
        found = await search_stocks(user, db, formula=formula, market=market, sort=sort, limit=limit)
    except HTTPException as e:  # a formula mistake: say what's wrong so the model can fix it
        return {"error": e.detail}
    return {"total_matches": found.total_count,
            "stocks": [s.model_dump(exclude={"status", "signal"}, exclude_none=True, mode="json") for s in found.stocks]}


async def call_tool(name: str, args: dict, user: dict, db: Any) -> dict:
    from app.api.v1.chat import _run_tool

    if name == "screen_stocks":
        return await screen_stocks(args, user, db)
    return await _run_tool(name, args, user, db, redis=None, turn="")


@router.post("")
async def mcp(request: Request, db: DBSession, redis: RedisClient) -> Response:
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") != settings.frontend_url.rstrip("/"):  # DNS rebinding guard (MCP spec)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Origin not allowed")
    token, user = await _token_user(request, db)
    await enforce_rate_limit(redis, f"mcp:{token.id}", CALLS_PER_MINUTE, 60)
    try:
        msg = await request.json()
    except ValueError:
        return _rpc(None, error=(-32700, "Parse error"))
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
        return _rpc(None, error=(-32600, "Invalid request: send one JSON-RPC 2.0 message"))
    if "id" not in msg:  # a notification (e.g. notifications/initialized): nothing to answer
        return Response(status_code=status.HTTP_202_ACCEPTED)
    id_, method, params = msg["id"], msg["method"], msg.get("params") or {}

    if method == "initialize":
        asked = params.get("protocolVersion")
        return _rpc(id_, {
            "protocolVersion": asked if asked in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "quantara", "version": settings.app_version},
            "instructions": INSTRUCTIONS,
        })
    if method == "ping":
        return _rpc(id_, {})
    if method == "tools/list":
        return _rpc(id_, {"tools": TOOLS})
    if method == "tools/call":
        name, args = params.get("name"), params.get("arguments") or {}
        if not isinstance(name, str) or name not in TOOL_NAMES or not isinstance(args, dict):
            return _rpc(id_, error=(-32602, f"Unknown tool: {name}"))
        token.last_used_at = utcnow()
        await db.commit()
        result = await call_tool(name, args, user_dict(user), db)
        return _rpc(id_, {"content": [{"type": "text", "text": json.dumps(result, default=str)}],
                          "isError": "error" in result})
    return _rpc(id_, error=(-32601, f"Method not found: {method}"))
