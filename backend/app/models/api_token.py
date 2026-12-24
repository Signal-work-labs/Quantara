"""Access tokens for the MCP server: personal ones made in Settings, and ones apps get by OAuth sign-in."""

from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.clock import utcnow
from app.core.database import Base


class ApiToken(Base):
    __tablename__ = "api_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="SHA-256 of the token")
    prefix: Mapped[str] = mapped_column(String(12), nullable=False, comment="Start of the token, to tell them apart")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Set for tokens an app got by OAuth sign-in (claude.ai, ChatGPT): they expire and are renewed by refresh token
    client_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("oauth_clients.client_id", ondelete="CASCADE"), nullable=True
    )
    refresh_hash: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True, comment="SHA-256")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class OAuthClient(Base):
    """An app that registered itself (RFC 7591 dynamic client registration). Public client: PKCE, no secret."""

    __tablename__ = "oauth_clients"

    client_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    redirect_uris: Mapped[list] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
