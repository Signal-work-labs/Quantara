"""OAuth 2.1 for the MCP server, so claude.ai, ChatGPT and other connectors can sign in instead of pasting a token.

The MCP authorization spec's shape: protected-resource metadata (RFC 9728), authorization-server metadata
(RFC 8414), dynamic client registration (RFC 7591), authorization code + PKCE S256 only, public clients only.
The user approves on the app's own consent page while signed in normally (password, two-factor, passkey).
Access tokens are ApiToken rows like personal tokens, but expire and rotate with a refresh token.

Public on purpose: the metadata, registration, authorize and token endpoints carry no user data; the consent
endpoints need a signed-in user.
"""

import base64
import hashlib
import json
import secrets
from datetime import timedelta
from html import escape
from typing import Annotated, Any
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel
from sqlalchemy import delete, func, select

from app.api.v1.audit import create_audit_log
from app.core.clock import utcnow
from app.core.config import settings
from app.core.dependencies import CurrentUser, DBSession, RedisClient, enforce_rate_limit
from app.core.plans import require_feature
from app.models.api_token import ApiToken, OAuthClient

router = APIRouter()  # under /api/v1/oauth
well_known = APIRouter()  # at the site root; the frontend's nginx sends /.well-known/oauth-* here

SCOPE = "quantara.read"
ACCESS_TTL = timedelta(hours=1)
REFRESH_TTL = timedelta(days=60)  # unused this long, the app has to sign in again
REQUEST_TTL = 600  # seconds to approve on the consent page
CODE_TTL = 300
MAX_CLIENTS = 500  # registration is open to anyone, so cap it
REGISTRATIONS_PER_HOUR = 10


def base_url() -> str:
    return settings.frontend_url.rstrip("/")


def resource_url() -> str:
    return f"{base_url()}/api/v1/mcp"


def resource_metadata_url() -> str:
    return f"{base_url()}/.well-known/oauth-protected-resource/api/v1/mcp"


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


# --- Discovery ---

def _protected_resource() -> dict:
    return {"resource": resource_url(), "authorization_servers": [base_url()], "scopes_supported": [SCOPE],
            "bearer_methods_supported": ["header"], "resource_name": "Quantara"}


@well_known.get("/.well-known/oauth-protected-resource", include_in_schema=False)
@well_known.get("/.well-known/oauth-protected-resource/api/v1/mcp", include_in_schema=False)
async def protected_resource_metadata() -> dict:
    return _protected_resource()


@well_known.get("/.well-known/oauth-authorization-server", include_in_schema=False)
async def authorization_server_metadata() -> dict:
    base = base_url()
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/api/v1/oauth/authorize",
        "token_endpoint": f"{base}/api/v1/oauth/token",
        "registration_endpoint": f"{base}/api/v1/oauth/register",
        "scopes_supported": [SCOPE],
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
    }


# --- Dynamic client registration ---

def _redirect_ok(uri: Any) -> bool:
    """https anywhere, or http only back to this machine (desktop clients); no fragments."""
    if not isinstance(uri, str) or len(uri) > 500:
        return False
    parts = urlsplit(uri)
    if parts.fragment or not parts.netloc:
        return False
    return parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1", "::1"))


def _oauth_error(error: str, description: str, code: int = 400) -> JSONResponse:
    return JSONResponse({"error": error, "error_description": description}, status_code=code,
                        headers={"Cache-Control": "no-store"})


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register_client(request: Request, db: DBSession, redis: RedisClient) -> JSONResponse:
    ip = request.client.host if request.client else "unknown"
    await enforce_rate_limit(redis, f"oauth-register:{ip}", REGISTRATIONS_PER_HOUR, 3600, fail_closed=True)
    try:
        body = await request.json()
    except ValueError:
        return _oauth_error("invalid_client_metadata", "Send the client metadata as JSON")
    uris = body.get("redirect_uris") if isinstance(body, dict) else None
    if not isinstance(uris, list) or not 1 <= len(uris) <= 5 or not all(_redirect_ok(u) for u in uris):
        return _oauth_error("invalid_redirect_uri", "Give 1-5 redirect URIs: https, or http to localhost")
    if body.get("token_endpoint_auth_method", "none") != "none":
        return _oauth_error("invalid_client_metadata", "Only public clients (PKCE, no secret) are supported")
    if (await db.scalar(select(func.count()).select_from(OAuthClient)) or 0) >= MAX_CLIENTS:
        return _oauth_error("invalid_client_metadata", "Registration is closed on this server", 403)
    name = str(body.get("client_name") or "").strip()[:100] or urlsplit(uris[0]).hostname or "An app"
    client = OAuthClient(client_id=secrets.token_urlsafe(24), name=name, redirect_uris=uris)
    db.add(client)
    await db.commit()
    return JSONResponse({
        "client_id": client.client_id, "client_name": name, "redirect_uris": uris,
        "client_id_issued_at": int(client.created_at.timestamp()), "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "scope": SCOPE,
    }, status_code=201, headers={"Cache-Control": "no-store"})


# --- Authorization: the browser comes here, then goes to the consent page ---

def _error_page(message: str) -> HTMLResponse:
    """For a bad client or redirect URI: never redirect to an address we can't vouch for."""
    return HTMLResponse(f"<!doctype html><title>Quantara</title><p>This sign-in link isn't valid: {escape(message)}</p>",
                        status_code=400)


@router.get("/authorize", include_in_schema=False, response_model=None)
async def authorize(
    db: DBSession, redis: RedisClient, client_id: str = "", redirect_uri: str = "", response_type: str = "",
    code_challenge: str = "", code_challenge_method: str = "", state: str | None = None,
    scope: str | None = None, resource: str | None = None,
) -> RedirectResponse | HTMLResponse:
    client = await db.get(OAuthClient, client_id) if client_id else None
    if client is None:
        return _error_page("unknown app")
    if redirect_uri not in client.redirect_uris:
        return _error_page("the return address isn't one the app registered")

    def back(error: str, description: str) -> RedirectResponse:  # errors the app should hear about
        query = {"error": error, "error_description": description, "iss": base_url(), **({"state": state} if state else {})}
        return RedirectResponse(f"{redirect_uri}{'&' if '?' in redirect_uri else '?'}{urlencode(query)}", status_code=302)

    if response_type != "code":
        return back("unsupported_response_type", "Only response_type=code is supported")
    if code_challenge_method != "S256" or not 43 <= len(code_challenge) <= 128:
        return back("invalid_request", "PKCE with S256 is required")
    if resource and resource.rstrip("/") != resource_url():
        return back("invalid_target", "This server only issues tokens for its MCP endpoint")
    request_id = secrets.token_urlsafe(24)
    await redis.set(f"oauth:req:{request_id}", json.dumps({
        "client_id": client_id, "redirect_uri": redirect_uri, "code_challenge": code_challenge, "state": state,
    }), ex=REQUEST_TTL)
    return RedirectResponse(f"{base_url()}/oauth/consent?{urlencode({'request': request_id})}", status_code=302)


class ConsentRequest(BaseModel):
    app: str
    redirect_host: str


class ConsentAnswer(BaseModel):
    approve: bool


class ConsentResult(BaseModel):
    redirect: str


async def _pending(redis: Any, db: DBSession, request_id: str) -> tuple[dict, OAuthClient]:
    raw = await redis.get(f"oauth:req:{request_id[:64]}")
    client = await db.get(OAuthClient, json.loads(raw)["client_id"]) if raw else None
    if not raw or client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail="This sign-in request has expired. Start again from the app.")
    return json.loads(raw), client


@router.get("/requests/{request_id}", response_model=ConsentRequest)
async def consent_request(request_id: str, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> dict:
    pending, client = await _pending(redis, db, request_id)
    return {"app": client.name, "redirect_host": urlsplit(pending["redirect_uri"]).hostname or ""}


@router.post("/requests/{request_id}", response_model=ConsentResult)
async def answer_consent(
    request_id: str, body: ConsentAnswer, current_user: CurrentUser, db: DBSession, redis: RedisClient
) -> dict:
    pending, client = await _pending(redis, db, request_id)
    await redis.delete(f"oauth:req:{request_id[:64]}")  # one answer per request
    query: dict[str, str] = {"iss": base_url()}
    if body.approve:
        require_feature(current_user, "mcp")
        code = secrets.token_urlsafe(32)
        await redis.set(f"oauth:code:{_hash(code)}", json.dumps({
            "client_id": client.client_id, "redirect_uri": pending["redirect_uri"],
            "code_challenge": pending["code_challenge"], "user_id": int(current_user["id"]),
        }), ex=CODE_TTL)
        query["code"] = code
        await create_audit_log(db, user_id=int(current_user["id"]), action="oauth_approve", entity="oauth_client",
                               entity_id=client.client_id, data={"app": client.name})
    else:
        query |= {"error": "access_denied", "error_description": "The user declined"}
    if pending.get("state"):
        query["state"] = pending["state"]
    uri = pending["redirect_uri"]
    return {"redirect": f"{uri}{'&' if '?' in uri else '?'}{urlencode(query)}"}


# --- Token endpoint ---

def _pkce_ok(verifier: str, challenge: str) -> bool:
    if not 43 <= len(verifier) <= 128:
        return False
    digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return secrets.compare_digest(digest, challenge)


async def _issue(db: DBSession, row: ApiToken) -> JSONResponse:
    access, refresh = "qt_" + secrets.token_urlsafe(32), "qr_" + secrets.token_urlsafe(32)
    row.token_hash, row.refresh_hash, row.prefix = _hash(access), _hash(refresh), access[:10]
    row.expires_at = utcnow() + ACCESS_TTL
    await db.commit()
    return JSONResponse({"access_token": access, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
                         "refresh_token": refresh, "scope": SCOPE},
                        headers={"Cache-Control": "no-store", "Pragma": "no-cache"})


@router.post("/token")
async def token(
    db: DBSession, redis: RedisClient,
    grant_type: Annotated[str, Form()],
    client_id: Annotated[str, Form()] = "",
    code: Annotated[str, Form()] = "",
    redirect_uri: Annotated[str, Form()] = "",
    code_verifier: Annotated[str, Form()] = "",
    refresh_token: Annotated[str, Form()] = "",
) -> JSONResponse:
    client = await db.get(OAuthClient, client_id) if client_id else None
    if client is None:
        return _oauth_error("invalid_client", "Unknown client_id", 401)

    if grant_type == "authorization_code":
        raw = await redis.getdel(f"oauth:code:{_hash(code)}") if code else None  # a code works once
        grant = json.loads(raw) if raw else None
        if (not grant or grant["client_id"] != client_id or grant["redirect_uri"] != redirect_uri
                or not _pkce_ok(code_verifier, grant["code_challenge"])):
            return _oauth_error("invalid_grant", "The code is wrong, used or expired")
        # Reconnecting the same app replaces its old grant, so the Settings list doesn't fill up
        await db.execute(delete(ApiToken).where(ApiToken.user_id == grant["user_id"], ApiToken.client_id == client_id))
        row = ApiToken(user_id=grant["user_id"], name=client.name[:60], client_id=client_id, token_hash="", prefix="")
        db.add(row)
        return await _issue(db, row)

    if grant_type == "refresh_token":
        found = (await db.execute(select(ApiToken).where(
            ApiToken.refresh_hash == _hash(refresh_token), ApiToken.client_id == client_id,
        ))).scalar_one_or_none() if refresh_token else None
        if found is None or (found.last_used_at or found.created_at) < utcnow() - REFRESH_TTL:
            return _oauth_error("invalid_grant", "The refresh token is wrong, used or expired")
        found.last_used_at = utcnow()
        return await _issue(db, found)  # rotates: the old refresh token stops working

    return _oauth_error("unsupported_grant_type", "Use authorization_code or refresh_token")
