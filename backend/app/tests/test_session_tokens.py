"""Verify compatibility with the HS256 tokens issued before the library change."""

import base64
import hmac
import json
from datetime import UTC, datetime, timedelta

from app.core.config import settings
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_access_token,
    decode_ignoring_expiry,
    verify_token,
)


def _legacy_token(payload: dict[str, str | int]) -> str:
    def base64url(data: bytes) -> bytes:
        return base64.urlsafe_b64encode(data).rstrip(b"=")

    header = base64url(b'{"alg":"HS256","typ":"JWT"}')
    body = base64url(json.dumps(payload, separators=(",", ":")).encode())
    value = b".".join((header, body))
    signature = hmac.digest(settings.secret_key.encode(), value, "sha256")
    return b".".join((value, base64url(signature))).decode()


def test_existing_access_and_refresh_tokens_remain_valid(monkeypatch):
    monkeypatch.setattr(settings, "algorithm", "HS256")
    claims = {"sub": "synthetic-user", "exp": int((datetime.now(UTC) + timedelta(minutes=5)).timestamp())}
    assert verify_token(_legacy_token({**claims, "type": "access"}))["sub"] == "synthetic-user"
    assert verify_token(_legacy_token({**claims, "type": "refresh"}), "refresh")["sub"] == "synthetic-user"


def test_expired_tokens_are_only_readable_for_sign_out(monkeypatch):
    monkeypatch.setattr(settings, "algorithm", "HS256")
    claims = {"sub": "synthetic-user", "exp": int((datetime.now(UTC) - timedelta(minutes=5)).timestamp())}
    expired = _legacy_token(claims)
    assert decode_access_token(expired) is None
    assert decode_ignoring_expiry(expired) == claims
    assert decode_access_token("invalid") is None
    assert decode_access_token(_legacy_token({"sub": "synthetic-user"})) is None


def test_issued_access_and_refresh_tokens_stay_separate(monkeypatch):
    monkeypatch.setattr(settings, "algorithm", "HS256")
    claims = {"sub": "synthetic-user"}
    access = create_access_token(claims)
    refresh = create_refresh_token(claims)
    assert verify_token(access) is not None
    assert verify_token(refresh, "refresh") is not None
    assert verify_token(access, "refresh") is None
    assert verify_token(refresh) is None
