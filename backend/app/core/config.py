"""Core configuration using Pydantic Settings."""


from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Application
    app_name: str = "Quantara"
    app_version: str = "0.1.0"
    environment: str = "development"
    debug: bool = False
    log_level: str = "INFO"

    # Security
    secret_key: str = Field(..., min_length=32)
    algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    refresh_token_expire_days: int = 7
    # Fernet key for stored user credentials. Unset: derived from secret_key (rotating
    # secret_key would then make stored credentials unreadable, so set this in production).
    credential_encryption_key: str | None = None

    # Database
    database_url: str = Field(..., description="PostgreSQL connection string")
    database_pool_size: int = 20
    database_max_overflow: int = 10

    # Redis
    redis_url: str = Field(..., description="Redis connection string")

    # OpenAI
    openai_api_key: str = Field(..., description="OpenAI API key")
    openai_model: str = "gpt-4o"
    # Described screens ("profitable mid caps...") can go to a small local model instead: an OpenAI-compatible
    # address such as Ollama's http://slm:11434/v1. Unset: OpenAI. OpenAI also answers when the local one fails.
    screen_llm_url: str | None = None
    screen_llm_model: str = "qwen2.5:3b"
    openai_max_tokens: int = 4096
    openai_temperature: float = 0.1

    # SEC EDGAR
    sec_user_agent: str = Field(
        "Quantara admin@example.com", description="SEC EDGAR User-Agent string"
    )

    # Exact origin of the installed web app, opt-in per deployment.
    passkey_origin: str | None = None

    # Slack incoming webhook for price alerts and watchlist signals (unset: off).
    slack_webhook_url: str | None = None
    # Slack bot in Socket Mode (no public URL): chat with the assistant from Slack. Both tokens unset: off.
    slack_bot_token: str | None = None  # xoxb-...
    slack_app_token: str | None = None  # xapp-..., with the connections:write scope
    # Who may use it: comma-separated SlackUserID:QuantaraUserID pairs, e.g. "U0123ABCD:8". Others are refused.
    slack_users: str = ""
    # Outgoing email (any SMTP provider, STARTTLS on 587). With host and from set, reset links are emailed to the
    # account's own address instead of being posted to Slack.
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_user: str | None = None
    smtp_password: str | None = None
    smtp_from: str | None = None  # e.g. "Quantara <no-reply@example.com>"
    # Public URL of the web UI, used to build password-reset links
    frontend_url: str = "http://localhost:5173"
    # Sign-up needs a single-use invite link (python -m app.services.invites); false lets anyone register
    invite_only: bool = True
    # Comma-separated emails that may open /admin: access requests and each user's plan
    admin_emails: str = ""
    # The shared, read-only demo account anyone can open from /welcome/ (seed it: python -m app.services.demo).
    # Empty turns the demo off.
    demo_email: str = ""
    # Sign in with Google: OAuth client from Google Cloud (Web application). Only GOOGLE_ALLOWED_EMAILS
    # (comma-separated) may use it, and it creates their account on first sign-in. Any of the three unset: off.
    google_client_id: str | None = None
    google_client_secret: str | None = None
    google_allowed_emails: str = ""
    # Defaults to FRONTEND_URL + /api/v1/auth/google/callback; register the same URI with Google
    google_redirect_uri: str | None = None

    # Sentry DSN for error monitoring (unset: off)
    sentry_dsn: str | None = None

    # CORS
    cors_origins: str = "http://localhost:5173,http://localhost:3000"

    # Rate Limiting
    login_rate_limit_per_minute: int = 10
    research_generation_limit_per_hour: int = 20

    # Research reports older than this are regenerated on next request
    research_cache_max_age_hours: int = 24

    # Background Tasks
    enable_background_tasks: bool = True
    # Optional operator-managed exports with permission for the intended use.
    stock_fundamentals_file: str | None = None
    fund_nav_file: str | None = None

    @field_validator("google_allowed_emails")
    @classmethod
    def parse_google_allowed_emails(cls, v: str) -> frozenset[str]:
        return frozenset(e.strip().lower() for e in v.split(",") if e.strip())

    @field_validator("cors_origins")
    @classmethod
    def parse_cors_origins(cls, v: str) -> list[str]:
        """Parse CORS origins from comma-separated string."""
        return [origin.strip() for origin in v.split(",")]

    @property
    def is_production(self) -> bool:
        """Check if running in production environment."""
        return self.environment.lower() == "production"

    @property
    def is_development(self) -> bool:
        """Check if running in development environment."""
        return self.environment.lower() == "development"


# Global settings instance
settings = Settings()
