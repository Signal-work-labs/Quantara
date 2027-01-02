"""FastAPI main application."""

from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

import sentry_sdk
from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import settings
from app.core.database import engine
from app.core.logging import configure_logging, get_logger

# Configure logging
configure_logging()
logger = get_logger(__name__)

# Error monitoring is opt-in: nothing is sent unless SENTRY_DSN is set
if settings.sentry_dsn:
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        environment=settings.environment,
        release=settings.app_version,
        send_default_pii=False,
        traces_sample_rate=0.0,
    )


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator:
    """Application lifespan events."""
    # Startup
    logger.info(f"Starting {settings.app_name} v{settings.app_version}")
    logger.info(f"Environment: {settings.environment}")

    # Schema is owned by Alembic: run `alembic upgrade head` before starting the app.

    # Seed database with core stocks if empty
    from sqlalchemy import select

    from app.core.database import AsyncSessionLocal
    from app.models.stock import Stock

    async with AsyncSessionLocal() as session:
        try:
            core_stocks = [
                Stock(
                    ticker="AAPL",
                    name="Apple Inc.",
                    sector="Technology",
                ),
                Stock(
                    ticker="MSFT",
                    name="Microsoft Corp.",
                    sector="Technology",
                ),
                Stock(
                    ticker="NVDA",
                    name="NVIDIA Corp.",
                    sector="Technology",
                ),
                Stock(
                    ticker="TSLA",
                    name="Tesla Inc.",
                    sector="Consumer Discretionary",
                ),
                Stock(
                    ticker="GOOGL",
                    name="Alphabet Inc.",
                    sector="Technology",
                ),
                Stock(
                    ticker="AMZN",
                    name="Amazon.com Inc.",
                    sector="Consumer Discretionary",
                ),
                Stock(
                    ticker="META",
                    name="Meta Platforms Inc.",
                    sector="Technology",
                ),
                # Indian Bluechips (NIFTY 50)
                Stock(
                    ticker="RELIANCE.NS",
                    name="Reliance Industries Ltd",
                    sector="Energy",
                ),
                Stock(
                    ticker="TCS.NS",
                    name="Tata Consultancy Services Ltd",
                    sector="Technology",
                ),
                Stock(
                    ticker="HDFCBANK.NS",
                    name="HDFC Bank Ltd",
                    sector="Financials",
                ),
                Stock(
                    ticker="INFY.NS",
                    name="Infosys Ltd",
                    sector="Technology",
                ),
                Stock(
                    ticker="ICICIBANK.NS",
                    name="ICICI Bank Ltd",
                    sector="Financials",
                ),
                Stock(
                    # Post-demerger listing (TATAMOTORS.NS is delisted); quotes and
                    # fundamentals are filled in by the price refresh job.
                    ticker="TMCV.NS",
                    name="Tata Motors Ltd",
                    sector="Consumer Discretionary",
                ),
                Stock(
                    ticker="ITC.NS",
                    name="ITC Ltd",
                    sector="Consumer Staples",
                ),
                Stock(
                    ticker="BHARTIARTL.NS",
                    name="Bharti Airtel Ltd",
                    sector="Communication Services",
                ),
                Stock(
                    ticker="LT.NS",
                    name="Larsen & Toubro Ltd",
                    sector="Industrials",
                ),
                Stock(
                    ticker="SUNPHARMA.NS",
                    name="Sun Pharmaceutical Industries",
                    sector="Healthcare",
                ),
            ]
            existing_tickers = (await session.execute(select(Stock.ticker))).scalars().all()
            existing_set = set(existing_tickers)
            to_add = [s for s in core_stocks if s.ticker not in existing_set]
            if to_add:
                session.add_all(to_add)
                await session.commit()
                logger.info(f"Successfully seeded {len(to_add)} missing universe stocks.")
        except Exception as seed_err:
            logger.error(f"Error seeding database: {seed_err}")
            await session.rollback()

    # Background jobs. Every worker schedules them; Postgres advisory locks let one run each pass.
    import asyncio

    from app.services.event_alerts import run_periodic_daily_digest
    from app.services.exchange_feeds import run_periodic_exchange_feeds
    from app.services.filing_watch import run_periodic_filing_watch
    from app.services.held_research import run_periodic_held_research
    from app.services.live_prices import run_periodic_live_prices
    from app.services.monthly_plan import run_periodic_monthly_plan
    from app.services.nse_market import run_periodic_holiday_refresh
    from app.services.price_service import run_periodic_price_refresh
    from app.services.signal_engine import run_periodic_signal_processing
    from app.services.stock_directory import run_periodic_directory_refresh

    bg_tasks: list[asyncio.Task] = []
    if settings.enable_background_tasks:
        bg_tasks = [
            asyncio.create_task(run_periodic_signal_processing(interval_seconds=3600)),
            asyncio.create_task(run_periodic_price_refresh()),
            asyncio.create_task(run_periodic_filing_watch()),
            asyncio.create_task(run_periodic_exchange_feeds()),
            asyncio.create_task(run_periodic_live_prices()),
            asyncio.create_task(run_periodic_directory_refresh()),
            asyncio.create_task(run_periodic_held_research()),
            asyncio.create_task(run_periodic_daily_digest()),
            asyncio.create_task(run_periodic_monthly_plan()),
            asyncio.create_task(run_periodic_holiday_refresh()),
        ]
        logger.info("Background signal, price, filing watch, directory, nightly research, daily digest and monthly plan tasks started")
    if settings.slack_bot_token and settings.slack_app_token:
        from app.services.slack_bot import run_slack_bot

        bg_tasks.append(asyncio.create_task(run_slack_bot()))
    app.state.bg_tasks = bg_tasks

    yield

    # Shutdown
    logger.info("Shutting down application")
    for task in bg_tasks:
        task.cancel()
    results = await asyncio.gather(*bg_tasks, return_exceptions=True)
    for result in results:
        if isinstance(result, Exception) and not isinstance(result, asyncio.CancelledError):
            logger.error(f"Error stopping background task: {result}")

    await engine.dispose()


# Create FastAPI app
app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Risk-intelligent investment research system",
    lifespan=lifespan,
    docs_url="/docs" if settings.is_development else None,
    redoc_url="/redoc" if settings.is_development else None,
)

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def prevent_api_caching(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
    response = await call_next(request)
    if request.url.path.startswith("/api/v1/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/health")
async def health_check() -> dict:
    """Health check endpoint."""
    return {
        "status": "healthy",
        "app": settings.app_name,
        "version": settings.app_version,
        "environment": settings.environment,
    }


@app.get("/")
async def root() -> dict:
    """Root endpoint."""
    return {
        "message": f"Welcome to {settings.app_name} API",
        "version": settings.app_version,
        "docs": "/docs" if settings.is_development else "Documentation disabled in production",
    }


# Include API routers
from app.api.v1 import (
    admin,
    assets,
    audit,
    auth,
    chat,
    funds,
    google_auth,
    journal,
    market,
    mcp,
    oauth,
    passkeys,
    portfolio,
    price_alerts,
    protection,
    recommendations,
    reminders,
    research,
    risk,
    screens,
    signals,
    tax,
    usage,
    users,
    watchlist,
)

app.include_router(auth.router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(users.router, prefix="/api/v1/users", tags=["users"])
app.include_router(admin.router, prefix="/api/v1/admin", tags=["admin"])
app.include_router(passkeys.router, prefix="/api/v1/auth/passkeys", tags=["auth"])
app.include_router(google_auth.router, prefix="/api/v1/auth/google", tags=["auth"])
app.include_router(research.router, prefix="/api/v1", tags=["research"])
app.include_router(
    recommendations.router, prefix="/api/v1/recommendations", tags=["recommendations"]
)
app.include_router(signals.router, prefix="/api/v1/signals", tags=["signals"])
app.include_router(chat.router, prefix="/api/v1/chat", tags=["chat"])
app.include_router(portfolio.router, prefix="/api/v1/portfolio", tags=["portfolio"])
app.include_router(funds.router, prefix="/api/v1/funds", tags=["funds"])
app.include_router(risk.router, prefix="/api/v1", tags=["risk"])
app.include_router(audit.router, prefix="/api/v1/audit", tags=["audit"])
app.include_router(market.router, prefix="/api/v1/market", tags=["market"])
app.include_router(watchlist.router, prefix="/api/v1/watchlist", tags=["watchlist"])
app.include_router(journal.router, prefix="/api/v1/journal", tags=["journal"])
app.include_router(screens.router, prefix="/api/v1/screens", tags=["screens"])
app.include_router(price_alerts.router, prefix="/api/v1/alerts/price", tags=["alerts"])
app.include_router(reminders.router, prefix="/api/v1/alerts/reminders", tags=["alerts"])
app.include_router(assets.router, prefix="/api/v1/assets", tags=["assets"])
app.include_router(tax.router, prefix="/api/v1/tax", tags=["tax"])
app.include_router(protection.router, prefix="/api/v1/protection", tags=["protection"])
app.include_router(mcp.router, prefix="/api/v1/mcp", tags=["mcp"])
app.include_router(oauth.router, prefix="/api/v1/oauth", tags=["oauth"])
app.include_router(usage.router, prefix="/api/v1/usage", tags=["usage"])
app.include_router(oauth.well_known)


@app.exception_handler(Exception)
async def global_exception_handler(request: Any, exc: Exception) -> JSONResponse:
    """Global exception handler."""
    logger.error(f"Unhandled exception: {exc}", exc_info=True)
    sentry_sdk.capture_exception(exc)  # no-op when Sentry is not configured
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=settings.is_development,
    )
