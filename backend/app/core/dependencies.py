"""FastAPI dependencies for dependency injection."""

from collections.abc import AsyncGenerator
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.browser_session import matches_browser
from app.core.config import settings
from app.core.database import get_db
from app.core.logging import get_logger
from app.core.plans import plan_features
from app.core.request_scope import bind_request_user
from app.core.security import decrypt_credential, verify_token

logger = get_logger(__name__)

# Security scheme
security = HTTPBearer()


async def get_redis() -> AsyncGenerator[Redis, None]:
    """Get Redis client connection."""
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        yield redis
    finally:
        await redis.aclose()


async def get_current_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(security)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict:
    """Get current authenticated user from JWT token."""
    token = credentials.credentials
    payload = verify_token(token)

    if payload is None or not matches_browser(request, payload):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_id: str | None = payload.get("sub")
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )

    from sqlalchemy import select

    from app.models.user import User

    stmt = select(User).where(User.id == int(user_id))
    result = await db.execute(stmt)
    user = result.scalar_one_or_none()

    if user is None or not user.is_active or payload.get("ver", 0) != user.token_version:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )

    await bind_request_user(db, user.id)
    current = user_dict(user)
    if current["is_demo"] and request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path not in DEMO_WRITES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=DEMO_READ_ONLY)
    return current


# The demo is shared by everyone who opens it, so nothing it does may change its data; these change nothing lasting
DEMO_WRITES = frozenset({"/api/v1/chat/", "/api/v1/chat/stream", "/api/v1/watchlist/alerts/seen",
                         "/api/v1/usage/view",  # a page-visit count, not the demo's data
                         # POSTs that only work something out (their inputs are too big for a URL) and save nothing
                         "/api/v1/portfolio/simulate", "/api/v1/protection/compare", "/api/v1/protection/calculators/life",
                         "/api/v1/protection/calculators/risk", "/api/v1/protection/calculators/health"})
DEMO_READ_ONLY = "This is the demo, with sample data, so changes are turned off. Sign in to use your own."


def is_demo(email: str) -> bool:
    return bool(settings.demo_email) and email.lower() == settings.demo_email.lower()


def is_admin(email: str) -> bool:
    return email.lower() in {e.strip().lower() for e in settings.admin_emails.split(",") if e.strip()}


def user_dict(user: Any) -> dict:
    """The current-user shape every endpoint receives (also used by the Slack bot)."""
    return {
        "id": str(user.id),
        "email": user.email,
        "risk_level": user.risk_level,
        "volatility_tolerance": user.volatility_tolerance,
        "investment_horizon": user.investment_horizon,
        "sector_preferences": user.sector_preferences,
        "is_active": user.is_active,
        "openai_api_key": decrypt_credential(user.openai_api_key),
        "sec_user_agent": user.sec_user_agent,
        "is_demo": is_demo(user.email),
        "plan": user.plan,
        "features": sorted(plan_features(user.plan)),
        "is_admin": is_admin(user.email),
    }


async def enforce_rate_limit(
    redis: Redis, key: str, limit: int, window_seconds: int, *, fail_closed: bool = False
) -> None:
    """Fixed window with an atomic counter/expiry; deny sensitive actions if Redis fails."""
    redis_key = f"ratelimit:{key}"
    try:
        async with redis.pipeline(transaction=True) as transaction:
            transaction.incr(redis_key)
            transaction.expire(redis_key, window_seconds, nx=True)
            count, _ = await transaction.execute()
    except Exception as error:
        # Never log Redis URLs or keys (login keys include email addresses).
        logger.warning("Rate limiter unavailable", error_type=type(error).__name__)
        if fail_closed:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="This action is temporarily unavailable. Please try again shortly.",
                headers={"Retry-After": "30"},
            ) from None
        return
    if count > limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many requests, please try again later.",
            headers={"Retry-After": str(window_seconds)},
        )


# Type aliases for common dependencies
DBSession = Annotated[AsyncSession, Depends(get_db)]
RedisClient = Annotated[Redis, Depends(get_redis)]
CurrentUser = Annotated[dict, Depends(get_current_user)]


async def get_admin_user(current_user: CurrentUser) -> dict:
    if not current_user["is_admin"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admins only")
    return current_user


AdminUser = Annotated[dict, Depends(get_admin_user)]
