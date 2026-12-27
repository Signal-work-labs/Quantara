"""Event reminders: the Events page's "Set reminder" for a results date, ex-date or IPO."""

from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.dependencies import CurrentUser, DBSession
from app.models.event_reminder import EventReminder

router = APIRouter()

MAX_PENDING = 100
IST = ZoneInfo("Asia/Kolkata")


class ReminderCreate(BaseModel):
    ticker: str = Field(..., pattern=r"^[A-Za-z0-9&.\-^]{1,40}$")
    kind: Literal["results", "corporate_action", "ipo"]
    event_date: date
    label: str = Field(..., min_length=1, max_length=200)


class ReminderResponse(BaseModel):
    id: int
    ticker: str
    kind: str
    event_date: date
    label: str
    sent_at: datetime | None


def _out(r: EventReminder) -> ReminderResponse:
    return ReminderResponse(id=r.id, ticker=r.ticker, kind=r.kind, event_date=r.event_date, label=r.label, sent_at=r.sent_at)


@router.get("/", response_model=list[ReminderResponse])
async def list_reminders(current_user: CurrentUser, db: DBSession) -> list[ReminderResponse]:
    """The user's reminders for events from today on, soonest first."""
    rows = (await db.execute(select(EventReminder).where(
        EventReminder.user_id == int(current_user["id"]), EventReminder.event_date >= datetime.now(IST).date(),
    ).order_by(EventReminder.event_date))).scalars().all()
    return [_out(r) for r in rows]


@router.post("/", response_model=ReminderResponse, status_code=status.HTTP_201_CREATED)
async def create_reminder(request: ReminderCreate, current_user: CurrentUser, db: DBSession) -> ReminderResponse:
    """Remind the user the afternoon before `event_date` (in the bell, and by Slack or email if they have them)."""
    user_id = int(current_user["id"])
    if request.event_date < datetime.now(IST).date():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That event has already happened")
    pending = (await db.execute(select(func.count()).where(
        EventReminder.user_id == user_id, EventReminder.sent_at.is_(None),
    ))).scalar_one()
    if pending >= MAX_PENDING:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"You can have at most {MAX_PENDING} reminders waiting")
    ticker = request.ticker.upper()
    duplicate = HTTPException(status.HTTP_409_CONFLICT, "You already have this reminder")
    if (await db.execute(select(EventReminder.id).where(
        EventReminder.user_id == user_id, EventReminder.ticker == ticker,
        EventReminder.kind == request.kind, EventReminder.event_date == request.event_date,
    ))).first():
        raise duplicate
    reminder = EventReminder(user_id=user_id, ticker=ticker, kind=request.kind,
                             event_date=request.event_date, label=request.label.strip())
    db.add(reminder)
    try:
        await db.commit()
    except IntegrityError:  # a second click racing the first
        await db.rollback()
        raise duplicate from None
    await db.refresh(reminder)
    return _out(reminder)


@router.delete("/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_reminder(reminder_id: int, current_user: CurrentUser, db: DBSession) -> None:
    reminder = await db.get(EventReminder, reminder_id)
    if reminder is None or reminder.user_id != int(current_user["id"]):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Reminder not found")
    await db.delete(reminder)
    await db.commit()
