"""Unit tests for Redis-outage behavior without use of a real account or Redis."""

from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException
from redis.exceptions import ConnectionError as RedisConnectionError

from app.core.dependencies import enforce_rate_limit


def redis_with_pipeline(*, count=1, error=None):
    redis = MagicMock()
    pipeline = redis.pipeline.return_value
    pipeline.__aenter__.return_value = pipeline
    pipeline.execute = AsyncMock(return_value=(count, True), side_effect=error)
    return redis, pipeline


@pytest.mark.asyncio
async def test_authentication_throttle_returns_retryable_unavailable_if_redis_is_down():
    redis, _ = redis_with_pipeline(error=RedisConnectionError("test outage"))
    with pytest.raises(HTTPException) as exc:
        await enforce_rate_limit(redis, "unit:auth", 3, 60, fail_closed=True)
    assert exc.value.status_code == 503
    assert exc.value.headers == {"Retry-After": "30"}


@pytest.mark.asyncio
async def test_non_sensitive_rate_limit_can_degrade_when_configured():
    redis, _ = redis_with_pipeline(error=RedisConnectionError("test outage"))
    await enforce_rate_limit(redis, "unit:read", 3, 60)


@pytest.mark.asyncio
async def test_counter_and_non_sliding_expiration_are_queued_together():
    redis, pipeline = redis_with_pipeline(count=4)
    with pytest.raises(HTTPException) as exc:
        await enforce_rate_limit(redis, "unit:auth", 3, 60, fail_closed=True)
    assert exc.value.status_code == 429
    redis.pipeline.assert_called_once_with(transaction=True)
    pipeline.incr.assert_called_once_with("ratelimit:unit:auth")
    pipeline.expire.assert_called_once_with("ratelimit:unit:auth", 60, nx=True)
    pipeline.execute.assert_awaited_once()
