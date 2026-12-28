"""Push notifications to Slack: DMs from the Quantara bot to linked users, else an incoming webhook (no-op when neither is set).
Also plain email over SMTP, for messages meant for one account's owner, and `notify_user`, which uses both."""

import asyncio
import re
import smtplib
from email.message import EmailMessage

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.logging import get_logger
from app.core.plans import PLANS

logger = get_logger(__name__)
EMAIL_PLANS = [plan for plan, features in PLANS.items() if "email_alerts" in features]


def linked_users(raw: str) -> dict[str, int]:
    """Parse "U0123ABCD:8,U0456EFGH:9" into {Slack user ID: Quantara user ID}; malformed pairs are skipped."""
    pairs: dict[str, int] = {}
    for part in raw.split(","):
        slack_id, _, user_id = part.strip().partition(":")
        if slack_id and user_id.strip().isdigit():
            pairs[slack_id] = int(user_id)
    return pairs


def _bot_recipients(user_id: int | None = None) -> list[str]:
    if not settings.slack_bot_token:
        return []
    return [s for s, u in linked_users(settings.slack_users).items() if user_id is None or u == user_id]


def slack_configured() -> bool:
    return bool(_bot_recipients() or settings.slack_webhook_url)


async def notify_slack(text: str, user_id: int | None = None) -> bool:
    """Send `text` to Slack; returns whether it got there. Failures are logged, never raised.

    The bot is preferred: a webhook dies silently when the Slack app is reinstalled. With `user_id`, only that
    Quantara user's linked Slack accounts get it, and never the shared webhook channel.
    """
    recipients = _bot_recipients(user_id)
    if user_id is not None and not recipients:
        return False
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            if recipients:
                ok = True
                for slack_id in recipients:  # a user ID as the channel posts in the bot's DM with that user
                    resp = await client.post(
                        "https://slack.com/api/chat.postMessage",
                        headers={"Authorization": f"Bearer {settings.slack_bot_token}"},
                        json={"channel": slack_id, "text": text},
                    )
                    if not resp.json().get("ok"):
                        logger.warning(f"Slack DM failed: {resp.json().get('error')}")
                        ok = False
                return ok
            if not settings.slack_webhook_url:
                return False
            resp = await client.post(settings.slack_webhook_url, json={"text": text})
            if resp.status_code != 200:
                logger.warning(f"Slack webhook failed: {resp.status_code} {resp.text[:100]}")
                return False
            return True
    except Exception as e:  # type only: httpx messages include the webhook URL, which is a secret
        logger.warning(f"Slack notification failed: {type(e).__name__}")
        return False


def email_configured() -> bool:
    return bool(settings.smtp_host and settings.smtp_from)


def _send(message: EmailMessage) -> None:
    with smtplib.SMTP(settings.smtp_host or "", settings.smtp_port, timeout=20) as smtp:
        smtp.starttls()
        if settings.smtp_user and settings.smtp_password:
            smtp.login(settings.smtp_user, settings.smtp_password)
        smtp.send_message(message)


async def send_email(to: str, subject: str, body: str) -> bool:
    """Email `body` to `to`; returns whether the server took it. Failures are logged, never raised."""
    if not email_configured():
        return False
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = settings.smtp_from, to, subject
    message.set_content(body)
    try:
        await asyncio.to_thread(_send, message)
        return True
    except (OSError, smtplib.SMTPException) as e:
        logger.warning(f"Email to an account failed: {e}")
        return False


def slack_user_ids() -> set[int]:
    """Quantara users the Slack bot can DM."""
    return set(linked_users(settings.slack_users).values()) if settings.slack_bot_token else set()


async def alert_user_ids(db: AsyncSession) -> set[int]:
    """Everyone a per-user alert can reach: Slack-linked users, plus active users who turned on email alerts."""
    from app.models.user import User

    ids = slack_user_ids()
    if email_configured():
        rows = await db.execute(select(User.id).where(
            User.email_alerts.is_(True), User.is_active.is_(True), User.plan.in_(EMAIL_PLANS)))
        ids |= set(rows.scalars().all())
    return ids


def plain_text(text: str) -> str:
    """Slack mrkdwn to plain email text: <url|label> -> label (url), *bold* -> bold."""
    text = re.sub(r"<([^<>|]+)\|([^<>]+)>", r"\2 (\1)", text)
    text = re.sub(r"<(https?://[^<>]+)>", r"\1", text)
    return re.sub(r"(?<![\w*])\*([^*\n]+)\*(?![\w*])", r"\1", text)


async def notify_user(db: AsyncSession, user_id: int, subject: str, text: str) -> bool:
    """Slack DM if the user is linked, and email if they turned it on; True if either got there."""
    from app.models.user import User

    sent = await notify_slack(text, user_id) if user_id in slack_user_ids() else False
    if email_configured():
        user = await db.get(User, user_id)
        if user and user.is_active and user.email_alerts and user.plan in EMAIL_PLANS:
            body = plain_text(text) + "\n\n--\nTurn these emails off in Quantara: Settings, Email alerts."
            sent = await send_email(user.email, subject, body) or sent
    return sent
