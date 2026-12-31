"""Sign in with Google (OpenID Connect, authorization code + PKCE), for allowed emails only.

An address may use it when an admin has approved its access request on /admin, or it is in GOOGLE_ALLOWED_EMAILS
(server .env, for people added by hand); either stands in for an invite. Google
must say the email is verified. An account with two-factor login on still needs its code: Google only gets it as far
as a short-lived, single-use, this-browser-only ticket, which POST /verify trades for a session with a valid code.

The ID token comes straight from Google's token endpoint over TLS with our client secret, so per OpenID Connect
Core 3.1.3.7 its claims are checked (issuer, audience, expiry, nonce) without fetching Google's signing keys.
"""

import base64
import hashlib
import json
import secrets
import time
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.api.v1.audit import create_audit_log
from app.api.v1.auth import TokenResponse, _issue_tokens
from app.core.config import settings
from app.core.dependencies import DBSession, RedisClient, enforce_rate_limit
from app.core.security import get_password_hash
from app.core.two_factor import verify_second_factor
from app.models.access_request import AccessRequest
from app.models.user import User

router = APIRouter()

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
STATE_COOKIE = "quantara_google_state"
STATE_SECONDS = 600
# Google done, two-factor code still owed: how long the ticket lasts and how many wrong codes it takes
CODE_COOKIE = "quantara_google_2fa"
CODE_SECONDS = 300
CODE_TRIES = 5
EXPIRED = "That Google sign-in expired. Choose Continue with Google again."


def enabled() -> bool:
    return bool(settings.google_client_id and settings.google_client_secret)


async def allowed(db: DBSession, email: str) -> bool:
    """On the .env allowlist, or an access request an admin approved (stored lowercased)."""
    if email in settings.google_allowed_emails:
        return True
    return await db.scalar(select(AccessRequest.id).where(AccessRequest.email == email, AccessRequest.status == "approved")) is not None


def redirect_uri() -> str:
    return settings.google_redirect_uri or f"{settings.frontend_url.rstrip('/')}/api/v1/auth/google/callback"


def _back_to_login(result: str) -> RedirectResponse:
    response = RedirectResponse(f"{settings.frontend_url.rstrip('/')}/login?google={result}", status_code=303)
    response.delete_cookie(STATE_COOKIE, path="/api/v1/auth/google")
    return response


def _state_key(state: str) -> str:
    return f"google_state:{hashlib.sha256(state.encode()).hexdigest()}"


def _code_key(ticket: str) -> str:
    return f"google_2fa:{hashlib.sha256(ticket.encode()).hexdigest()}"


def _claims(id_token: str) -> dict[str, Any]:
    payload = id_token.split(".")[1]
    claims: dict[str, Any] = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    return claims


async def exchange_code(code: str, verifier: str) -> dict[str, Any]:
    """Google's token response for an authorization code."""
    async with httpx.AsyncClient(timeout=10) as http:
        reply = await http.post(TOKEN_URL, data={
            "code": code, "code_verifier": verifier, "grant_type": "authorization_code",
            "client_id": settings.google_client_id, "client_secret": settings.google_client_secret,
            "redirect_uri": redirect_uri(),
        })
    reply.raise_for_status()
    token: dict[str, Any] = reply.json()
    return token


@router.get("/enabled")
async def google_enabled() -> dict[str, bool]:
    return {"enabled": enabled()}


@router.get("/start")
async def start(request: Request, redis: RedisClient) -> RedirectResponse:
    if not enabled():
        return _back_to_login("unavailable")
    ip = request.client.host if request.client else "unknown"
    await enforce_rate_limit(redis, f"google:{ip}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    state, verifier, nonce = (secrets.token_urlsafe(32) for _ in range(3))
    await redis.set(_state_key(state), json.dumps({"verifier": verifier, "nonce": nonce}), ex=STATE_SECONDS)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    response = RedirectResponse(AUTHORIZE_URL + "?" + urlencode({
        "client_id": settings.google_client_id, "redirect_uri": redirect_uri(), "response_type": "code",
        "scope": "openid email", "state": state, "nonce": nonce, "prompt": "select_account",
        "code_challenge": challenge, "code_challenge_method": "S256",
    }), status_code=303)
    # Lax, not Strict: Google's redirect back is a cross-site navigation. Ties the reply to this browser.
    response.set_cookie(STATE_COOKIE, state, max_age=STATE_SECONDS, path="/api/v1/auth/google",
                        httponly=True, secure=settings.is_production, samesite="lax")
    return response


@router.get("/callback")
async def callback(request: Request, db: DBSession, redis: RedisClient) -> RedirectResponse:
    if not enabled():
        return _back_to_login("unavailable")
    ip = request.client.host if request.client else "unknown"
    await enforce_rate_limit(redis, f"google:{ip}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    state, code = request.query_params.get("state", ""), request.query_params.get("code", "")
    if not state or not secrets.compare_digest(state, request.cookies.get(STATE_COOKIE, "")):
        return _back_to_login("expired")
    saved = await redis.getdel(_state_key(state))  # one use only
    if not saved or not code:
        return _back_to_login("expired" if not saved else "cancelled")
    pending = json.loads(saved)
    try:
        claims = _claims((await exchange_code(code, pending["verifier"]))["id_token"])
    except (httpx.HTTPError, KeyError, IndexError, ValueError):
        return _back_to_login("failed")

    email = str(claims.get("email", "")).strip().lower()
    if (claims.get("iss") not in ISSUERS or claims.get("aud") != settings.google_client_id
            or float(claims.get("exp", 0)) < time.time()
            or not secrets.compare_digest(str(claims.get("nonce", "")), pending["nonce"])
            or claims.get("email_verified") is not True or not email):
        return _back_to_login("failed")
    if not await allowed(db, email):
        await create_audit_log(db, user_id=None, action="login", entity="user", status="failure",
                               error_message="Google account not approved", data={"email": email})
        return _back_to_login("not_allowed")

    user = (await db.execute(select(User).where(func.lower(User.email) == email))).scalar_one_or_none()
    if user is None:
        # No usable password: this account signs in with Google until the owner resets one
        user = User(email=email, hashed_password=get_password_hash(secrets.token_urlsafe(32)))
        db.add(user)
        await db.commit()
        await db.refresh(user)
        await create_audit_log(db, user_id=user.id, action="register", entity="user", entity_id=str(user.id),
                               status="success", data={"method": "google"})
    elif not user.is_active:
        return _back_to_login("not_allowed")
    elif user.totp_enabled:
        ticket = secrets.token_urlsafe(32)
        await redis.set(_code_key(ticket), json.dumps({"user": user.id, "tries": 0}), ex=CODE_SECONDS)
        response = _back_to_login("code")
        # Strict: only this site's own sign-in page sends it, on the POST to /verify
        response.set_cookie(CODE_COOKIE, ticket, max_age=CODE_SECONDS, path="/api/v1/auth/google",
                            httponly=True, secure=settings.is_production, samesite="strict")
        return response

    await create_audit_log(db, user_id=user.id, action="login", entity="user", entity_id=str(user.id),
                           status="success", data={"method": "google"})
    response = _back_to_login("done")
    _issue_tokens(user, response)
    return response


class GoogleCodeRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=32)


@router.post("/verify", response_model=TokenResponse)
async def verify_code(body: GoogleCodeRequest, request: Request, response: Response, db: DBSession,
                      redis: RedisClient) -> TokenResponse:
    """Finish a Google sign-in for a two-factor account: the authenticator or a recovery code, as at /auth/login."""
    ip = request.client.host if request.client else "unknown"
    await enforce_rate_limit(redis, f"google:{ip}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    ticket = request.cookies.get(CODE_COOKIE, "")
    key = _code_key(ticket)
    saved = await redis.get(key) if ticket else None
    if not saved:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, EXPIRED)
    pending = json.loads(saved)
    user = await db.get(User, pending["user"])
    if user is None or not user.is_active or not user.totp_enabled:
        await redis.delete(key)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, EXPIRED)
    if not verify_second_factor(user, body.code):
        tries = pending["tries"] + 1
        if tries >= CODE_TRIES:
            await redis.delete(key)  # start again from Google, so a stolen ticket can't be guessed through
        else:
            await redis.set(key, json.dumps({**pending, "tries": tries}), keepttl=True)
        await create_audit_log(db, user_id=user.id, action="login", entity="user", entity_id=str(user.id),
                               status="failure", error_message="Wrong two-factor code", data={"method": "google"})
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid two-factor code")
    if not await redis.delete(key):  # one use: a second request racing with the same ticket gets nothing
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, EXPIRED)
    await db.commit()  # records the used code step / recovery code
    await create_audit_log(db, user_id=user.id, action="login", entity="user", entity_id=str(user.id),
                           status="success", data={"method": "google", "two_factor": True})
    response.delete_cookie(CODE_COOKIE, path="/api/v1/auth/google")
    return _issue_tokens(user, response)
