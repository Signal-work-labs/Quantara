"""Poll an approved export from the existing scheduled job; no lookups in web requests."""
import asyncio
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import settings
from app.core.logging import get_logger
from app.models.stock import Stock
from app.providers.stock_fundamentals import FileFundamentalsProvider, StockFundamentalsProvider

logger = get_logger(__name__)


async def refresh_sourced_fundamentals(
    db: AsyncSession, provider: StockFundamentalsProvider | None = None,
) -> int:
    if provider is None:
        if not settings.stock_fundamentals_file:
            return 0
        provider = FileFundamentalsProvider(Path(settings.stock_fundamentals_file))
    try:
        batch = await asyncio.to_thread(provider.load)
        today = utcnow().date()
        if any(obs.as_of > today for row in batch.rows for obs in row.metrics.values()):
            raise ValueError("future-dated observation")
    except (OSError, ValueError) as exc:
        logger.warning("Stock export rejected; last verified inputs retained", error_type=type(exc).__name__)
        return 0

    stocks: dict[str, Stock] = {}
    tickers = [row.ticker for row in batch.rows]
    for start in range(0, len(tickers), 500):
        stmt = select(Stock).where(Stock.ticker.in_(tickers[start:start + 500]))
        stocks.update((s.ticker, s) for s in (await db.scalars(stmt)).all())
    updated = 0
    for row in batch.rows:
        stock = stocks.get(row.ticker)
        if stock is None:
            continue
        previous = stock.sourced_fundamentals or {}
        incoming = {k: v.model_dump(mode="json") for k, v in row.metrics.items()}
        # Don't mix observations across exports: missing metrics remain visibly missing.
        # Reject a rollback for any overlapping metric; allow same-day corrections.
        if any(v["as_of"] < previous[k]["as_of"] for k, v in incoming.items() if k in previous):
            continue
        if incoming != previous:
            stock.sourced_fundamentals = incoming
            updated += 1
    await db.commit()
    if updated:
        logger.info("Updated sourced fundamentals", stocks=updated)
    return updated
