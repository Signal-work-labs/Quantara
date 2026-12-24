"""Stored earnings-call summaries, one per stock and transcript, so segment and KPI figures build a history."""

from datetime import datetime

from sqlalchemy import JSON, DateTime, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.clock import utcnow
from app.core.database import Base


class ConcallRecord(Base):
    __tablename__ = "concall_summaries"
    __table_args__ = (UniqueConstraint("ticker", "pdf_url"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    ticker: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    pdf_url: Mapped[str] = mapped_column(String(1000), nullable=False)
    quarter: Mapped[str] = mapped_column(String(20), nullable=False, comment='As the call named it, e.g. "Q2 FY27"')
    # summarize_transcript's output: tone, summary, guidance, highlights, concerns, segments, kpis
    data: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)
