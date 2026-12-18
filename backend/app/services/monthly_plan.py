"""The monthly action plan as a Slack DM: what to buy with the SIP, what to trim, what to look at again. Quantara
never places orders; each linked user gets the checklist and acts on it in their broker."""

import asyncio
from datetime import date, datetime
from typing import TYPE_CHECKING

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import sleep_wall
from app.core.config import settings
from app.core.logging import get_logger
from app.services.event_alerts import IST
from app.services.notify import linked_users, notify_slack

if TYPE_CHECKING:
    from app.api.v1.portfolio import ActionPlan

logger = get_logger(__name__)

PLAN_HOUR_IST = 9
SEND_BY_DAY = 7  # missed on the 1st (server down): still sent in the first week
CHECK_SECONDS = 30 * 60
VERB = {"buy": "Buy", "sell": "Sell", "review": "Look again at"}


def _rupees(v: float) -> str:
    digits = f"{abs(v):.0f}"
    head, tail = digits[:-3], digits[-3:]
    return "₹" + (",".join([head[max(0, i - 2):i] for i in range(len(head), 0, -2)][::-1]) + "," if head else "") + tail


def plan_text(plan: "ActionPlan", today: date) -> str:
    url = f"{settings.frontend_url.rstrip('/')}/plan"
    lines = [f":clipboard: *<{url}|Your plan for {today:%B}>*"]
    if not plan.monthly:
        lines.append("Save what you invest each month (Calculators, Retirement) to get a buy list.")
    for action in ("buy", "sell", "review"):
        steps = [s for s in plan.steps if s.action == action]
        if not steps:
            continue
        title = {"buy": f"Buy, {_rupees(plan.monthly or 0)} SIP", "sell": "Sell", "review": "Look again"}[action]
        lines.append(f"\n*{title}*")
        for s in steps:
            amount = f"{_rupees(s.amount)} " if s.amount else ""
            where = f" (in {', '.join(s.where)})" if s.where else " (new)" if action == "buy" else ""
            lines.append(f"☐ {amount}{s.name}{where}: {s.why}")
    shown = sum(1 for s in plan.steps if s.action == "review")
    if plan.review_count > shown:
        lines.append(f"…and {plan.review_count - shown} more on the Portfolios page (balance check and laggards)")
    if plan.goals:
        lines.append("\n*Your other goals*")
    for g in plan.goals:
        by = f"{g.by:%b %Y}"
        if g.on_track:
            lines.append(f"✓ {g.name}: on track for {_rupees(g.cost)} by {by} at {_rupees(g.monthly_now)} a month")
        elif g.monthly_needed is None:
            lines.append(f"☐ {g.name}: {by} has passed and it is short of {_rupees(g.cost)}")
        else:
            lines.append(f"☐ {g.name}: invest {_rupees(g.monthly_needed)} a month (now {_rupees(g.monthly_now)}) "
                         f"for {_rupees(g.cost)} by {by}")
    if len(lines) == 1 + (not plan.monthly):
        lines.append("Nothing to do this month.")
    lines.append("\n_Quantara doesn't place orders; this is research, not advice._")
    return "\n".join(lines)


async def build_plan(db: AsyncSession, user_id: int, today: date) -> str | None:
    from app.api.v1.portfolio import get_action_plan
    from app.core.dependencies import user_dict
    from app.models.user import User

    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        return None
    return plan_text(await get_action_plan(user_dict(user), db, None), today)


async def send_monthly_plan_if_due(now: datetime | None = None) -> bool:
    """Once a month per linked user, from the 1st at PLAN_HOUR_IST; a failed send retries at the next check."""
    from app.core.database import AsyncSessionLocal

    now = now or datetime.now(IST)
    if now.day > SEND_BY_DAY or (now.day == 1 and now.hour < PLAN_HOUR_IST) or not settings.slack_bot_token:
        return False
    sent = 0
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        async with AsyncSessionLocal() as db:
            for uid in sorted(set(linked_users(settings.slack_users).values())):
                key = f"plan:sent:{now:%Y-%m}:{uid}"
                if await redis.exists(key) or not (text := await build_plan(db, uid, now.date())):
                    continue
                if not await redis.set(key, "1", nx=True, ex=40 * 86400):
                    continue
                if await notify_slack(text, uid):
                    sent += 1
                else:
                    await redis.delete(key)
    finally:
        await redis.aclose()
    if sent:
        logger.info(f"Monthly plan sent to {sent} user(s)")
    return sent > 0


async def run_periodic_monthly_plan(interval_seconds: int = CHECK_SECONDS) -> None:
    import sentry_sdk

    while True:
        try:
            await send_monthly_plan_if_due()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error(f"Error sending the monthly plan: {e}", exc_info=True)
            sentry_sdk.capture_exception(e)
        await sleep_wall(interval_seconds)
