"""Which pages get opened: a visit count and an approximate count of people per page per day, in Redis.

Only the page's name is kept ("research/:id" for any stock page), never the ticker, path or anything typed.
"""

from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Query, status
from pydantic import BaseModel, Field

from app.core.clock import utcnow
from app.core.dependencies import AdminUser, CurrentUser, RedisClient

router = APIRouter()

KEEP_DAYS = 120
PAGE = r"^[a-z0-9-]{1,30}(/:id)?$"  # "home", "portfolios", "research/:id"


def _visits_key(day: date) -> str:
    return f"usage:{day.isoformat()}"


def _people_key(day: date, page: str) -> str:
    return f"usage:{day.isoformat()}:{page}"


class PageView(BaseModel):
    page: str = Field(pattern=PAGE)


class PageUsage(BaseModel):
    page: str
    visits: int
    people: int  # approximate (HyperLogLog), exact at these sizes


class UsageReport(BaseModel):
    days: int
    pages: list[PageUsage]


@router.post("/view", status_code=status.HTTP_204_NO_CONTENT)
async def record_view(body: PageView, current_user: CurrentUser, redis: RedisClient) -> None:
    """Count one page opening for today."""
    day = utcnow().date()
    visits, people = _visits_key(day), _people_key(day, body.page)
    async with redis.pipeline(transaction=False) as pipe:
        pipe.hincrby(visits, body.page, 1)
        pipe.pfadd(people, current_user["id"])
        pipe.expire(visits, timedelta(days=KEEP_DAYS))
        pipe.expire(people, timedelta(days=KEEP_DAYS))
        await pipe.execute()


@router.get("", response_model=UsageReport)
async def usage_report(admin: AdminUser, redis: RedisClient, days: Annotated[int, Query(ge=1, le=90)] = 30) -> UsageReport:
    """Visits and people per page over the last `days` days, most visited first."""
    today = utcnow().date()
    window = [today - timedelta(days=n) for n in range(days)]
    visits: dict[str, int] = {}
    for day in window:
        counts: dict = await redis.hgetall(_visits_key(day))  # type: ignore[misc]  # redis-py types it sync-or-async
        for page, count in counts.items():
            name = page.decode() if isinstance(page, bytes) else page
            visits[name] = visits.get(name, 0) + int(count)
    pages = [PageUsage(page=p, visits=v, people=await redis.pfcount(*[_people_key(d, p) for d in window]))
             for p, v in visits.items()]
    return UsageReport(days=days, pages=sorted(pages, key=lambda u: (-u.visits, u.page)))
