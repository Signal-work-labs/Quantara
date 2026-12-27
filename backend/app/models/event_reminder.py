"""Event reminder: tell a user the afternoon before a results date, ex-date or IPO they picked on the Events page."""

from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.clock import utcnow
from app.core.database import Base


class EventReminder(Base):
    """One-shot; `sent_at` is set once it's due (the day before at the digest hour) and it's in the bell."""

    __tablename__ = "event_reminders"
    __table_args__ = (UniqueConstraint("user_id", "ticker", "kind", "event_date"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    ticker: Mapped[str] = mapped_column(String(40), nullable=False, comment="Stock ticker, or the NSE symbol for an IPO")
    kind: Mapped[str] = mapped_column(String(20), nullable=False, comment="results | corporate_action | ipo")
    event_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


def reminder_link(kind: str, ticker: str) -> str:
    """Where a reminder points in the app: the IPO's page, or the stock's."""
    return f"/ipos/{ticker}" if kind == "ipo" else f"/research/{ticker}"
