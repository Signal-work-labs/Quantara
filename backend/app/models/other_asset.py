"""Savings held outside the app's portfolios (FDs, PPF, EPF, gold, cash), entered by hand for net worth."""

from datetime import date, datetime

from sqlalchemy import Date, DateTime, Float, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.clock import utcnow
from app.core.database import Base


class OtherAsset(Base):
    __tablename__ = "other_assets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(8), nullable=False, comment="fd | ppf | epf | gold | cash")
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    amount: Mapped[float] = mapped_column(Float, nullable=False, comment="Balance on as_of")
    as_of: Mapped[date] = mapped_column(Date, nullable=False)
    rate_pct: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Interest a year, compounded yearly")
    matures_on: Mapped[date | None] = mapped_column(Date, nullable=True, comment="Interest stops; reminded a week before")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)
