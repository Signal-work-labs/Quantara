"""Device-verified WebAuthn as an alternative to the TOTP step, not to the password."""

import json
import secrets
from hashlib import sha256
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Path, Request, Response
from pydantic import BaseModel, EmailStr, Field
from redis.exceptions import RedisError
from sqlalchemy import select
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorAttachment,
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.api.v1.audit import create_audit_log
from app.api.v1.auth import REFRESH_COOKIE, TokenResponse, _issue_tokens, refresh_session
from app.core.browser_session import browser_proof
from app.core.clock import utcnow
from app.core.config import settings
from app.core.dependencies import CurrentUser, DBSession, RedisClient, enforce_rate_limit
from app.core.security import verify_password, verify_token
from app.core.two_factor import verify_totp
from app.models.user import User

router = APIRouter()
TTL_SECONDS = 180
MAX_PASSKEYS = 5
KEY_ID = r"^[A-Za-z0-9_-]+$"
FAILURE = "Passkey verification failed. Use your authenticator code or try again."


class Enrollment(BaseModel):
    password: str = Field(max_length=128)
    code: str = Field(min_length=6, max_length=8)
    label: str = Field(min_length=1, max_length=48)


class SignIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=128)


class Proof(BaseModel):
    ceremony: str = Field(pattern=KEY_ID, min_length=43, max_length=43)
    credential: dict[str, Any]


class Challenge(BaseModel):
    user_id: int
    version: int
    challenge: str
    factor_digest: str
    label: str = ""


def relying_party() -> tuple[str, str] | None:
    """Trust only the configured app origin, not Host or forwarded request headers."""
    origin = settings.passkey_origin
    if not origin:
        return None
    url = urlsplit(origin)
    if (not url.hostname or url.username or url.password or url.path or url.query or url.fragment
        or origin != f"{url.scheme}://{url.netloc}"):
        return None
    if url.scheme != "https" and not (url.scheme == "http" and url.hostname == "localhost" and not settings.is_production):
        return None
    return origin, url.hostname


def origin_for(request: Request) -> tuple[str, str]:
    rp = relying_party()
    if not rp:
        raise HTTPException(404, "Passkeys aren’t enabled on this deployment.")
    if request.headers.get("origin") != rp[0]:
        raise HTTPException(403, "Open Quantara directly to use a passkey.")
    return rp


async def save_challenge(redis: RedisClient, action: str, user: User, challenge: bytes, label: str = "") -> str:
    handle = secrets.token_urlsafe(32)
    payload = Challenge(user_id=user.id, version=user.token_version,
                        challenge=bytes_to_base64url(challenge),
                        factor_digest=factor_digest(user), label=label)
    try:
        await redis.set(f"passkeys:{action}:{handle}", payload.model_dump_json(), ex=TTL_SECONDS)
    except RedisError as exc:
        raise HTTPException(503, "Passkeys are temporarily unavailable. Use your authenticator code.") from exc
    return handle


async def take_challenge(redis: RedisClient, action: str, handle: str) -> Challenge:
    try:
        raw = await redis.getdel(f"passkeys:{action}:{handle}")  # atomic, including parallel submissions
    except RedisError as exc:
        raise HTTPException(503, "Passkeys are temporarily unavailable. Use your authenticator code.") from exc
    if not raw:
        raise HTTPException(401, FAILURE)
    return Challenge.model_validate_json(raw)


async def locked_user(db: DBSession, user_id: int) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id).with_for_update()
                              .execution_options(populate_existing=True))
    return result.scalar_one_or_none()


def factor_digest(user: User) -> str:
    return sha256((user.totp_secret or "").encode()).hexdigest()


def user_can_use(user: User, pending: Challenge) -> bool:
    return (user.is_active and user.totp_enabled and user.token_version == pending.version
            and factor_digest(user) == pending.factor_digest)


def stored_keys(user: User) -> list[dict[str, Any]]:
    return user.passkeys or []


def descriptors(user: User) -> list[PublicKeyCredentialDescriptor]:
    return [PublicKeyCredentialDescriptor(id=base64url_to_bytes(row["id"])) for row in stored_keys(user)]


@router.get("")
async def get_passkeys(request: Request, current_user: CurrentUser, db: DBSession) -> dict[str, Any]:
    user = await db.get(User, int(current_user["id"]))
    keys = stored_keys(user) if user else []
    cookie = request.cookies.get(REFRESH_COOKIE)
    claims = verify_token(cookie, token_type="refresh") if cookie else None
    return {
        "available": relying_party() is not None,
        "two_factor_enabled": bool(user and user.totp_enabled),
        "app_lock": bool(claims and claims.get("lck")),  # this device asks for a passkey whenever the app opens
        "keys": [{k: row[k] for k in ("id", "label", "created_at")} for row in keys],
    }


async def require_enrollment(
    request: Enrollment, current_user: CurrentUser, db: DBSession, redis: RedisClient,
) -> User:
    await enforce_rate_limit(redis, f"passkeys:manage:{current_user['id']}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    user = await locked_user(db, int(current_user["id"]))
    if not user or not user.is_active or not user.totp_enabled:
        raise HTTPException(403, "Turn on authenticator-app two-factor login first.")
    if not verify_password(request.password, user.hashed_password) or not verify_totp(user, request.code):
        raise HTTPException(401, "Incorrect password or authenticator code. Use a new code.")
    return user


@router.post("/register/options")
async def registration_options(
    body: Enrollment, request: Request, current_user: CurrentUser, db: DBSession, redis: RedisClient,
) -> dict[str, Any]:
    _, rp_id = origin_for(request)
    user = await require_enrollment(body, current_user, db, redis)
    if len(stored_keys(user)) >= MAX_PASSKEYS:
        raise HTTPException(400, "Remove a passkey before adding another.")
    options = generate_registration_options(
        rp_id=rp_id, rp_name="Quantara", user_id=str(user.id).encode(), user_name=user.email,
        authenticator_selection=AuthenticatorSelectionCriteria(
            authenticator_attachment=AuthenticatorAttachment.PLATFORM,
            resident_key=ResidentKeyRequirement.PREFERRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ), exclude_credentials=descriptors(user), timeout=90_000,
    )
    handle = await save_challenge(redis, "register", user, options.challenge, body.label.strip() or "My device")
    await db.commit()
    return {"ceremony": handle, "options": json.loads(options_to_json(options))}


@router.post("/register/verify", status_code=204)
async def verify_registration(
    body: Proof, request: Request, current_user: CurrentUser, db: DBSession, redis: RedisClient,
) -> None:
    origin, rp_id = origin_for(request)
    pending = await take_challenge(redis, "register", body.ceremony)
    if pending.user_id != int(current_user["id"]):
        raise HTTPException(401, FAILURE)
    user = await locked_user(db, pending.user_id)
    if user is None or not user_can_use(user, pending) or len(stored_keys(user)) >= MAX_PASSKEYS:
        raise HTTPException(401, FAILURE)
    try:
        verified = verify_registration_response(
            credential=body.credential, expected_challenge=base64url_to_bytes(pending.challenge),
            expected_rp_id=rp_id, expected_origin=origin, require_user_verification=True,
        )
    except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
        raise HTTPException(401, FAILURE) from exc
    credential_id = bytes_to_base64url(verified.credential_id)
    keys = stored_keys(user)
    if any(row["id"] == credential_id for row in keys):
        raise HTTPException(409, "That passkey is already registered.")
    user.passkeys = [*keys, {
        "id": credential_id, "key": bytes_to_base64url(verified.credential_public_key),
        "counter": verified.sign_count, "label": pending.label, "created_at": utcnow().date().isoformat(),
    }]
    await create_audit_log(db, user_id=user.id, action="passkey_added", entity="user", entity_id=str(user.id))


@router.post("/login/options")
async def authentication_options(
    body: SignIn, request: Request, db: DBSession, redis: RedisClient,
) -> dict[str, Any]:
    _, rp_id = origin_for(request)
    client_ip = request.client.host if request.client else "unknown"
    # Share the existing login budget so this is not an extra password-guessing endpoint.
    await enforce_rate_limit(redis, f"login:{client_ip}:{body.email.lower()}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    user = await db.scalar(select(User).where(User.email == body.email))
    if (not user or not user.is_active or not verify_password(body.password, user.hashed_password)
        or not user.totp_enabled or not stored_keys(user)):
        raise HTTPException(401, "No passkey available for this sign-in. Use your authenticator code.")
    options = generate_authentication_options(
        rp_id=rp_id, allow_credentials=descriptors(user), user_verification=UserVerificationRequirement.REQUIRED,
        timeout=90_000,
    )
    handle = await save_challenge(redis, "login", user, options.challenge)
    return {"ceremony": handle, "options": json.loads(options_to_json(options))}


async def check_assertion(db: DBSession, body: Proof, origin: str, rp_id: str, pending: Challenge) -> User:
    """The user whose stored passkey signed the challenge (its counter moved on), else 401."""
    user = await locked_user(db, pending.user_id)
    if user is None or not user_can_use(user, pending):
        raise HTTPException(401, FAILURE)
    keys = stored_keys(user)
    credential_id = body.credential.get("id")
    entry = next((row for row in keys if row["id"] == credential_id), None)
    if entry is None:
        raise HTTPException(401, FAILURE)
    try:
        verified = verify_authentication_response(
            credential=body.credential, expected_challenge=base64url_to_bytes(pending.challenge),
            expected_rp_id=rp_id, expected_origin=origin, credential_public_key=base64url_to_bytes(entry["key"]),
            credential_current_sign_count=entry["counter"], require_user_verification=True,
        )
    except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
        raise HTTPException(401, FAILURE) from exc
    if bytes_to_base64url(verified.credential_id) != credential_id:
        raise HTTPException(401, FAILURE)
    user.passkeys = [{**row, "counter": verified.new_sign_count} if row is entry else row for row in keys]
    return user


@router.post("/login/verify", response_model=TokenResponse)
async def verify_authentication(
    body: Proof, request: Request, response: Response, db: DBSession, redis: RedisClient,
) -> TokenResponse:
    origin, rp_id = origin_for(request)
    pending = await take_challenge(redis, "login", body.ceremony)
    user = await check_assertion(db, body, origin, rp_id, pending)
    await create_audit_log(db, user_id=user.id, action="passkey_login", entity="user", entity_id=str(user.id))
    return _issue_tokens(user, response)


class AppLock(BaseModel):
    on: bool


@router.post("/lock", response_model=TokenResponse)
async def set_app_lock(
    body: AppLock, request: Request, response: Response, current_user: CurrentUser, db: DBSession,
) -> TokenResponse:
    """Turn the app lock on or off for this device: fresh tokens with or without the lock flag."""
    origin_for(request)
    user = await db.get(User, int(current_user["id"]))
    if user is None or (body.on and not (user.totp_enabled and stored_keys(user))):
        raise HTTPException(400, "Add a passkey on this device first.")
    await create_audit_log(db, user_id=user.id, action="app_lock_on" if body.on else "app_lock_off",
                           entity="user", entity_id=str(user.id))
    return _issue_tokens(user, response, browser_proof(request), locked=body.on)


@router.post("/unlock/options")
async def unlock_options(request: Request, db: DBSession, redis: RedisClient) -> dict[str, Any]:
    """A passkey challenge for the account this locked device is signed in to."""
    _, rp_id = origin_for(request)
    session = await refresh_session(request, db)
    if session is None or not session[1].get("lck"):
        raise HTTPException(401, "Sign in again.")
    user = session[0]
    await enforce_rate_limit(redis, f"passkeys:unlock:{user.id}", settings.login_rate_limit_per_minute, 60, fail_closed=True)
    if not user.totp_enabled or not stored_keys(user):
        raise HTTPException(401, "No passkey left for this account. Sign in again.")
    options = generate_authentication_options(
        rp_id=rp_id, allow_credentials=descriptors(user), user_verification=UserVerificationRequirement.REQUIRED,
        timeout=90_000,
    )
    handle = await save_challenge(redis, "unlock", user, options.challenge)
    return {"ceremony": handle, "options": json.loads(options_to_json(options))}


@router.post("/unlock/verify", response_model=TokenResponse)
async def unlock(
    body: Proof, request: Request, response: Response, db: DBSession, redis: RedisClient,
) -> TokenResponse:
    """Unlock this device with a passkey; it stays locked for the next time the app opens."""
    origin, rp_id = origin_for(request)
    pending = await take_challenge(redis, "unlock", body.ceremony)
    session = await refresh_session(request, db)
    if session is None or not session[1].get("lck") or session[0].id != pending.user_id:
        raise HTTPException(401, FAILURE)
    user = await check_assertion(db, body, origin, rp_id, pending)
    return _issue_tokens(user, response, browser_proof(request), locked=True)


@router.post("/{key_id}/delete", status_code=204)
async def delete_passkey(
    key_id: Annotated[str, Path(pattern=KEY_ID, max_length=1400)], body: Enrollment,
    request: Request, current_user: CurrentUser, db: DBSession, redis: RedisClient,
) -> None:
    origin_for(request)
    user = await require_enrollment(body, current_user, db, redis)
    keys = stored_keys(user)
    new_keys = [row for row in keys if row["id"] != key_id]
    if len(new_keys) == len(keys):
        raise HTTPException(404, "Passkey not found.")
    user.passkeys = new_keys
    await create_audit_log(db, user_id=user.id, action="passkey_removed", entity="user", entity_id=str(user.id))
