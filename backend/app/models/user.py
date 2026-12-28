"""User model for authentication and risk profiles."""

from datetime import datetime

from sqlalchemy import JSON, DateTime, Float, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.clock import utcnow
from app.core.database import Base


class User(Base):
    """User model with risk profile information."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)

    # Risk Profile
    risk_level: Mapped[str | None] = mapped_column(
        String(50), nullable=True, comment="Conservative, Moderate, Aggressive"
    )
    volatility_tolerance: Mapped[float | None] = mapped_column(
        Float, nullable=True, comment="0-100 scale"
    )
    investment_horizon: Mapped[int | None] = mapped_column(
        Integer, nullable=True, comment="Investment horizon in months"
    )
    sector_preferences: Mapped[dict | None] = mapped_column(
        JSON, nullable=True, comment="Preferred sectors and weights"
    )
    # Asset mix to rebalance towards: equity/debt/cash/gold % plus max_stock/max_sector limits; None: risk profile default
    target_mix: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # The Retirement calculator's inputs, saved to track progress against
    retirement_goal: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Other savings goals (app.api.v1.portfolio.Goal); money set aside for them isn't counted toward retirement
    goals: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # asset class -> AMFI scheme code the monthly SIP buys in that class, instead of what is held
    sip_funds: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Household details for the insurance cover planner (app.services.protection.ProtectionProfile), plus saved_on
    protection_profile: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Dated snapshots of the cover plan (name, score, gaps, premium), newest first; at most 50
    protection_snapshots: Mapped[list | None] = mapped_column(JSON, nullable=True)

    # External Credentials & Overrides
    openai_api_key: Mapped[str | None] = mapped_column(
        String(512), nullable=True, comment="Encrypted external OpenAI API key"
    )
    sec_user_agent: Mapped[str | None] = mapped_column(
        String(255), nullable=True, comment="Custom SEC User-Agent header"
    )

    # Metadata
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)
    # Bumped on logout; tokens carrying an older version are rejected.
    token_version: Mapped[int] = mapped_column(default=0, server_default="0", nullable=False)
    # Watchlist alerts detected after this are unread
    alerts_seen_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Alerts and digests also go to the account's email (needs SMTP on the server)
    email_alerts: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # free | premium; what each unlocks is app.core.plans.PLANS. Admins change it on /admin
    plan: Mapped[str] = mapped_column(String(20), default="free", server_default="free", nullable=False)

    # Two-factor login (authenticator app). The secret is encrypted; it exists but is
    # unused until totp_enabled, which is set once the user proves their app has it.
    passkeys: Mapped[list[dict] | None] = mapped_column(JSON, nullable=True)
    totp_secret: Mapped[str | None] = mapped_column(String(512), nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # Last accepted 30-second step, so a code can't be replayed
    totp_last_counter: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # SHA-256 hashes of the unused single-use recovery codes
    totp_recovery_codes: Mapped[list | None] = mapped_column(JSON, nullable=True)

    def __repr__(self) -> str:
        return f"<User(id={self.id}, email={self.email}, risk_level={self.risk_level})>"
