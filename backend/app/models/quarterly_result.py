"""A company's reported quarterly results, from its NSE integrated filing (XBRL)."""

from datetime import date, datetime

from sqlalchemy import Date, DateTime, Float, String, false
from sqlalchemy.orm import Mapped, mapped_column

from app.core.clock import utcnow
from app.core.database import Base


class QuarterlyResult(Base):
    __tablename__ = "quarterly_results"

    ticker: Mapped[str] = mapped_column(String(20), primary_key=True)
    quarter_end: Mapped[date] = mapped_column(Date, primary_key=True)
    consolidated: Mapped[bool] = mapped_column(nullable=False)
    revenue: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Revenue from operations, rupees")
    profit: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Profit for the period, rupees")
    eps: Mapped[float | None] = mapped_column(Float, nullable=True)
    owners_profit: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Profit attributable to shareholders")
    pbt: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Profit before tax")
    finance_costs: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Balance sheet at the quarter end: only half-yearly filings (Sep, Mar) carry one
    equity: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Total equity, minorities included")
    owners_equity: Mapped[float | None] = mapped_column(Float, nullable=True)
    borrowings: Mapped[float | None] = mapped_column(Float, nullable=True)
    assets: Mapped[float | None] = mapped_column(Float, nullable=True)
    current_liabilities: Mapped[float | None] = mapped_column(Float, nullable=True)
    cash: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Cash and cash equivalents")
    # Year to date from the cash-flow statement: 6 months at a half-year end, 12 at the year end
    operating_cash_flow: Mapped[float | None] = mapped_column(Float, nullable=True)
    capex: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Spent on property, plant and equipment")
    filed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    pdf_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class AnnualResult(Base):
    """A financial year's audited revenue and profit, from NSE's older results filings: the base of 3-year growth."""
    __tablename__ = "annual_results"

    ticker: Mapped[str] = mapped_column(String(20), primary_key=True)
    year_end: Mapped[date] = mapped_column(Date, primary_key=True)
    consolidated: Mapped[bool] = mapped_column(primary_key=True)
    revenue: Mapped[float | None] = mapped_column(Float, nullable=True, comment="null: looked for, not filed")
    profit: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class QuarterlyEps(Base):
    """A quarter's EPS, book value and share count from NSE's older results filings (2019 to Dec 2024), for P/E and P/B history.

    Kept apart from quarterly_results so the latest-quarter metrics never read a years-old quarter.
    """
    __tablename__ = "quarterly_eps"

    ticker: Mapped[str] = mapped_column(String(20), primary_key=True)
    quarter_end: Mapped[date] = mapped_column(Date, primary_key=True)
    consolidated: Mapped[bool] = mapped_column(primary_key=True)
    eps: Mapped[float | None] = mapped_column(Float, nullable=True, comment="null: the filing has no EPS")
    book: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Shareholders' equity, rupees: half-year and year ends")
    shares: Mapped[float | None] = mapped_column(Float, nullable=True, comment="Paid-up capital over face value")
    book_read: Mapped[bool] = mapped_column(default=True, server_default=false(), nullable=False)
