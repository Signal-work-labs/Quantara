"""Require a separate browser-held secret for both access and refresh tokens."""

from hashlib import sha256
from hmac import compare_digest
from secrets import token_urlsafe
from typing import Any

from fastapi import Request, Response

from app.core.config import settings


def browser_cookie_name() -> str:
    # __Host- cookies cannot be set by a sibling subdomain.
    return "__Host-quantara_browser" if settings.is_production else "quantara_browser"


def browser_proof(request: Request) -> str | None:
    value = request.cookies.get(browser_cookie_name())
    return value if value and len(value) == 43 and value.isascii() else None


def proof_digest(proof: str) -> str:
    return sha256(proof.encode("ascii")).hexdigest()


def matches_browser(request: Request, claims: dict[str, Any]) -> bool:
    proof = browser_proof(request)
    digest = claims.get("bnd")
    return bool(proof and isinstance(digest, str) and digest.isascii()
                and compare_digest(proof_digest(proof), digest))


def issue_browser_cookie(response: Response, proof: str | None = None) -> str:
    value = proof or token_urlsafe(32)
    response.set_cookie(
        browser_cookie_name(), value, max_age=settings.refresh_token_expire_days * 86400,
        path="/", httponly=True, secure=settings.is_production, samesite="strict",
    )
    return value


def clear_browser_cookie(response: Response) -> None:
    response.delete_cookie(browser_cookie_name(), path="/", secure=settings.is_production,
                           httponly=True, samesite="strict")
