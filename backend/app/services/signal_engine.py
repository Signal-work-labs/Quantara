"""
Signal Engine

Framework for detecting market signals:
- Earnings surprises
- Institutional buying
- Insider buying
- Sentiment spikes
"""

import time
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any

import sentry_sdk
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import sleep_wall, utcnow
from app.core.logging import get_logger

logger = get_logger(__name__)


class SignalType(StrEnum):
    """Types of market signals."""

    EARNINGS_SURPRISE = "earnings_surprise"
    INSTITUTIONAL_BUYING = "institutional_buying"
    INSIDER_BUYING = "insider_buying"
    SENTIMENT_SPIKE = "sentiment_spike"
    LARGE_DEAL = "large_deal"  # NSE bulk/block deals, netted per day
    PROMOTER_PLEDGE = "promoter_pledge"  # NSE promoter pledge disclosures
    PROMOTER_HOLDING_CHANGE = "promoter_holding_change"  # NSE shareholding pattern, quarter on quarter


@dataclass
class Signal:
    """Market signal data structure."""

    ticker: str
    signal_type: SignalType
    strength: float  # 0-100
    confidence: float  # 0-100
    timestamp: datetime
    metadata: dict


class SignalEngine:
    """Market signal detection engine."""

    def detect_earnings_surprise(
        self,
        ticker: str,
        actual_eps: float,
        estimated_eps: float,
        timestamp: datetime | None = None,
    ) -> Signal | None:
        """
        Detect earnings surprise signals.

        Args:
            ticker: Stock ticker
            actual_eps: Actual EPS reported
            estimated_eps: Estimated/consensus EPS
            timestamp: Signal timestamp

        Returns:
            Signal if surprise detected, None otherwise
        """
        if estimated_eps == 0:
            return None

        # Calculate surprise percentage
        surprise_pct = ((actual_eps - estimated_eps) / abs(estimated_eps)) * 100

        # Only signal if surprise > 5%
        if abs(surprise_pct) < 5:
            return None

        # Calculate strength based on surprise magnitude
        strength = min(abs(surprise_pct) * 2, 100)

        # Confidence is high for earnings data
        confidence = 95.0

        logger.info(
            f"Earnings surprise detected for {ticker}: "
            f"actual={actual_eps}, estimated={estimated_eps}, surprise={surprise_pct:.1f}%"
        )

        return Signal(
            ticker=ticker,
            signal_type=SignalType.EARNINGS_SURPRISE,
            strength=strength,
            confidence=confidence,
            timestamp=timestamp or utcnow(),
            metadata={
                "actual_eps": actual_eps,
                "estimated_eps": estimated_eps,
                "surprise_pct": surprise_pct,
            },
        )

    def detect_institutional_buying(
        self,
        ticker: str,
        institutional_ownership_change: float,
        num_institutions_buying: int,
        timestamp: datetime | None = None,
    ) -> Signal | None:
        """
        Detect institutional buying signals.

        Args:
            ticker: Stock ticker
            institutional_ownership_change: Change in institutional ownership %
            num_institutions_buying: Number of institutions increasing positions
            timestamp: Signal timestamp

        Returns:
            Signal if institutional buying detected, None otherwise
        """
        # Require at least 2% increase and 3+ institutions
        if institutional_ownership_change < 2.0 or num_institutions_buying < 3:
            return None

        # Calculate strength
        ownership_component = min(institutional_ownership_change * 10, 50)
        institution_component = min(num_institutions_buying * 5, 50)
        strength = ownership_component + institution_component

        # Confidence based on number of institutions
        confidence = min(60 + (num_institutions_buying * 5), 95)

        logger.info(
            f"Institutional buying detected for {ticker}: "
            f"ownership_change={institutional_ownership_change:.1f}%, "
            f"institutions={num_institutions_buying}"
        )

        return Signal(
            ticker=ticker,
            signal_type=SignalType.INSTITUTIONAL_BUYING,
            strength=strength,
            confidence=confidence,
            timestamp=timestamp or utcnow(),
            metadata={
                "ownership_change_pct": institutional_ownership_change,
                "num_institutions": num_institutions_buying,
            },
        )

    def detect_insider_buying(
        self,
        ticker: str,
        insider_buy_volume: float,
        insider_sell_volume: float,
        num_insiders_buying: int,
        timestamp: datetime | None = None,
    ) -> Signal | None:
        """
        Detect insider buying signals.

        Args:
            ticker: Stock ticker
            insider_buy_volume: Dollar volume of insider buys
            insider_sell_volume: Dollar volume of insider sells
            num_insiders_buying: Number of insiders buying
            timestamp: Signal timestamp

        Returns:
            Signal if insider buying detected, None otherwise
        """
        # Require positive net buying and at least 2 insiders
        net_buying = insider_buy_volume - insider_sell_volume

        if net_buying <= 0 or num_insiders_buying < 2:
            return None

        # Calculate buy/sell ratio
        if insider_sell_volume > 0:
            buy_sell_ratio = insider_buy_volume / insider_sell_volume
        else:
            buy_sell_ratio = 10.0  # All buying, no selling

        # Calculate strength
        ratio_component = min(buy_sell_ratio * 20, 60)
        insider_component = min(num_insiders_buying * 10, 40)
        strength = ratio_component + insider_component

        # Confidence moderate for insider data
        confidence = 75.0

        logger.info(
            f"Insider buying detected for {ticker}: "
            f"net_buying=${net_buying:,.0f}, "
            f"insiders={num_insiders_buying}"
        )

        return Signal(
            ticker=ticker,
            signal_type=SignalType.INSIDER_BUYING,
            strength=strength,
            confidence=confidence,
            timestamp=timestamp or utcnow(),
            metadata={
                "buy_volume": insider_buy_volume,
                "sell_volume": insider_sell_volume,
                "net_buying": net_buying,
                "num_insiders": num_insiders_buying,
                "buy_sell_ratio": buy_sell_ratio,
            },
        )

    def detect_sentiment_spike(
        self,
        ticker: str,
        current_sentiment: float,
        baseline_sentiment: float,
        mention_volume: int,
        baseline_volume: float = 0.0,
        timestamp: datetime | None = None,
    ) -> Signal | None:
        """A spike: the last day's headlines changed tone (by 0.2 or more on -1..1) against the stock's
        previous week, and there were at least 3 of them and at least twice its usual daily count."""
        sentiment_change = current_sentiment - baseline_sentiment
        if abs(sentiment_change) < 0.2 or mention_volume < 3 or mention_volume < 2 * baseline_volume:
            return None

        sentiment_component = min(abs(sentiment_change) * 100, 70)
        volume_component = min(mention_volume / max(baseline_volume, 1.0) * 10, 30)
        strength = sentiment_component + volume_component

        logger.info(f"Sentiment spike for {ticker}: change={sentiment_change:.2f}, "
                    f"headlines={mention_volume} vs {baseline_volume:.1f}/day")
        return Signal(
            ticker=ticker,
            signal_type=SignalType.SENTIMENT_SPIKE,
            strength=strength,
            confidence=60.0,  # headline word counts are a weak measure
            timestamp=timestamp or utcnow(),
            metadata={
                "current_sentiment": current_sentiment,
                "baseline_sentiment": baseline_sentiment,
                "sentiment_change": sentiment_change,
                "mention_volume": mention_volume,
                "baseline_volume": baseline_volume,
            },
        )

    def aggregate_signals(
        self,
        signals: list[Signal],
        ticker: str,
    ) -> float:
        """
        Aggregate multiple signals into a single score.

        Args:
            signals: List of signals for a ticker
            ticker: Stock ticker

        Returns:
            Aggregated signal score (0-100)
        """
        if not signals:
            return 50.0  # Neutral score

        # Weight signals by confidence
        weighted_sum = sum(s.strength * (s.confidence / 100) for s in signals)
        weight_total = sum(s.confidence / 100 for s in signals)

        if weight_total == 0:
            return 50.0

        aggregated = weighted_sum / weight_total

        logger.info(f"Aggregated {len(signals)} signals for {ticker}: score={aggregated:.1f}")

        return min(max(aggregated, 0), 100)

    async def fetch_sentiment_metrics(
        self, ticker: str, yahoo_provider: Any, redis: Any, now: float | None = None
    ) -> dict[str, Any] | None:
        """The last day's headlines against the previous week's, from headlines remembered between passes.

        Yahoo's feed holds only the latest ~20 headlines (5 hours for a busy stock, weeks for a quiet one),
        so each pass stores what it sees; None until this stock has been watched for a full baseline week.
        """
        now = now or time.time()
        key, since_key = f"news:{ticker}", f"news-since:{ticker}"
        seen = {n["title"]: n["provider_publish_time"] for n in await yahoo_provider.get_stock_news(ticker)
                if n.get("title") and n.get("provider_publish_time")}
        if seen:
            await redis.zadd(key, seen)
        await redis.zremrangebyscore(key, "-inf", now - (NEWS_BASELINE_DAYS + 1) * DAY)
        await redis.set(since_key, now, nx=True)
        if now - float(await redis.get(since_key)) < (NEWS_BASELINE_DAYS + 1) * DAY:
            return None
        recent = await redis.zrangebyscore(key, now - DAY, "+inf")
        older = await redis.zrangebyscore(key, now - (NEWS_BASELINE_DAYS + 1) * DAY, f"({now - DAY}")
        return {
            "current_sentiment": compute_financial_sentiment(recent),
            "baseline_sentiment": compute_financial_sentiment(older),
            "mention_volume": len(recent),
            "baseline_volume": len(older) / NEWS_BASELINE_DAYS,
            "headlines": recent[:5],
        }

    async def fetch_institutional_metrics(
        self, ticker: str, yahoo_provider: Any = None
    ) -> dict[str, Any]:
        """
        Fetch institutional ownership delta and institution count.

        Args:
            ticker: Stock ticker symbol.
            yahoo_provider: Optional YahooFinanceProvider instance.

        Returns:
            Dictionary with ownership_change_pct and num_institutions_buying.
        """
        if yahoo_provider is None:
            from app.providers.yahoo import YahooFinanceProvider

            yahoo_provider = YahooFinanceProvider()

        ownership_data = await yahoo_provider.get_institutional_ownership(ticker)
        return {
            "ownership_change_pct": ownership_data.get("ownership_change_pct", 0.0),
            "num_institutions_buying": ownership_data.get("num_institutions_buying", 0),
        }


DAY = 86_400
NEWS_BASELINE_DAYS = 7  # a stock's usual headline tone and count come from its previous week

POSITIVE_FINANCIAL_WORDS = {
    "beat", "beats", "beating", "surge", "surges", "surging", "growth", "growing",
    "record", "records", "bull", "bullish", "profit", "profits", "profitable",
    "upgrade", "upgrades", "upgraded", "gain", "gains", "gaining", "rally", "rallies",
    "outperform", "outperforms", "strong", "stronger", "strongest", "innovation",
    "breakthrough", "partnership", "dividend", "dividends", "revenue", "expansion",
    "high", "higher", "rebound", "soar", "soars", "soaring", "top", "tops",
}

NEGATIVE_FINANCIAL_WORDS = {
    "miss", "misses", "missing", "drop", "drops", "dropping", "plunge", "plunges",
    "fall", "falls", "falling", "loss", "losses", "bear", "bearish", "downgrade",
    "downgrades", "downgraded", "decline", "declines", "declining", "investigation",
    "lawsuit", "sued", "probe", "warning", "warns", "warned", "struggle", "struggles",
    "struggling", "slump", "weak", "weaker", "weakest", "cut", "cuts", "debt",
    "deficit", "default", "scandal", "fraud", "fine", "penalty", "halt",
}


def compute_financial_sentiment(texts: list[str]) -> float:
    """
    Compute polarity score (-1.0 to 1.0) from financial text headlines or summaries.
    """
    if not texts:
        return 0.0

    pos_count = 0
    neg_count = 0

    for text in texts:
        words = [w.strip(".,!?:;\"'()[]{}").lower() for w in text.split()]
        for w in words:
            if w in POSITIVE_FINANCIAL_WORDS:
                pos_count += 1
            elif w in NEGATIVE_FINANCIAL_WORDS:
                neg_count += 1

    total = pos_count + neg_count
    if total == 0:
        return 0.0

    return max(-1.0, min(1.0, (pos_count - neg_count) / total))


async def save_signal_to_db(db: AsyncSession, signal: Signal) -> None:
    """Save a detected signal to the database, ensuring stock exists."""
    from sqlalchemy import select

    from app.models.signal import Signal as DBSignal
    from app.models.stock import Stock

    # Ensure the stock exists in the database
    stmt_stock = select(Stock).where(Stock.ticker == signal.ticker)
    res_stock = await db.execute(stmt_stock)
    stock = res_stock.scalar_one_or_none()

    if not stock:
        # Placeholder with no invented sector or risk score: the price and risk jobs fill them in
        stock = Stock(ticker=signal.ticker, name=signal.ticker)
        db.add(stock)
        await db.commit()

    # Check if this exact signal (ticker, type, timestamp) already exists
    stmt_sig = select(DBSignal).where(
        DBSignal.ticker == signal.ticker,
        DBSignal.signal_type == signal.signal_type.value,
        DBSignal.timestamp == signal.timestamp,
    )
    res_sig = await db.execute(stmt_sig)
    existing_sig = res_sig.scalar_one_or_none()

    if not existing_sig:
        db_signal = DBSignal(
            ticker=signal.ticker,
            signal_type=signal.signal_type.value,
            strength=signal.strength,
            confidence=signal.confidence,
            data=signal.metadata,
            timestamp=signal.timestamp,
        )
        db.add(db_signal)
        await db.commit()
        logger.info(f"Saved signal {signal.signal_type.value} for {signal.ticker} to database")


def _signal_time(s: Any) -> datetime | None:
    """Timestamp of a Signal object or signal dict; None when it is missing or unparseable."""
    ts = s.get("timestamp") if isinstance(s, dict) else getattr(s, "timestamp", None)
    if isinstance(ts, str):
        try:
            return datetime.fromisoformat(ts)
        except ValueError:
            return None
    return ts if isinstance(ts, datetime) else None


# Arbitrary app-wide key for the Postgres advisory lock guarding the signal pass.
SIGNAL_PASS_LOCK_ID = 7_301_001


async def run_signal_pass_if_leader(sec: Any, yahoo: Any, engine: "SignalEngine") -> bool:
    """Run one signal pass unless another worker holds the lock; returns whether it ran."""
    from app.core.database import run_exclusive

    ran = await run_exclusive(SIGNAL_PASS_LOCK_ID, lambda: _run_signal_pass(sec, yahoo, engine))
    if not ran:
        logger.info("Signal pass already running in another worker; skipping")
    return ran


async def _run_signal_pass(sec: Any, yahoo: Any, engine: "SignalEngine") -> None:
    """Fetch SEC filings and market sentiment for every tracked ticker and store signals."""
    from sqlalchemy import select

    from app.core.database import AsyncSessionLocal
    from app.models.stock import Stock

    logger.info("Running scheduled signal generation pass...")

    # Dynamic active tickers from database if available, falling back to CIK_MAPPING
    tickers = list(sec.CIK_MAPPING.keys())
    try:
        async with AsyncSessionLocal() as session:
            stmt = select(Stock.ticker)
            db_res = await session.execute(stmt)
            db_tickers = db_res.scalars().all()
            if db_tickers:
                tickers = list(dict.fromkeys(tickers + list(db_tickers)))
            # SEC filings exist only for US stocks, and per-stock Yahoo news/holder calls for all ~500
            # tracked NSE stocks would be rate-limited; Indian stocks get these only if someone
            # watches or holds them (NSE deal/pledge signals below cover every tracked one).
            from sqlalchemy import union

            from app.models.portfolio import PortfolioPosition
            from app.models.watchlist import WatchlistItem

            held = set((await session.execute(
                union(select(WatchlistItem.ticker), select(PortfolioPosition.ticker))
            )).scalars())
            tickers = [t for t in tickers if not t.endswith((".NS", ".BO")) or t in held]
    except Exception as e:
        logger.warning(f"Unable to query active tickers from DB, using fallback: {e}")

    from redis.asyncio import Redis

    from app.core.config import settings

    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    day_start = utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    async with AsyncSessionLocal() as db:
        for ticker in tickers:
            # 1. Fetch Form 4 insider transactions
            try:
                logger.info(f"Fetching Form 4 insider transactions for {ticker}")
                txs = await sec.fetch_insider_transactions(ticker, limit=10)

                if txs:
                    insider_buy_vol = 0.0
                    insider_sell_vol = 0.0
                    insiders_buying = set()

                    for tx in txs:
                        shares = tx.get("shares") or 0.0
                        price = tx.get("price_per_share") or 0.0
                        vol = shares * price

                        if tx.get("classification") == "Buy":
                            insider_buy_vol += vol
                            insiders_buying.add(tx.get("reporting_owner"))
                        elif tx.get("classification") == "Sell":
                            insider_sell_vol += vol

                    num_insiders = len(insiders_buying)

                    insider_sig = engine.detect_insider_buying(
                        ticker=ticker,
                        insider_buy_volume=insider_buy_vol,
                        insider_sell_volume=insider_sell_vol,
                        num_insiders_buying=num_insiders,
                    )

                    if insider_sig:
                        await save_signal_to_db(db, insider_sig)
            except Exception as ins_err:
                logger.warning(f"Error processing insider signals for {ticker}: {ins_err}")

            # 2. Earnings surprises need consensus EPS estimates, which no free source here provides;
            # detect_earnings_surprise stays for when one is wired in (an invented estimate is worse
            # than no signal: it reported an 11% beat for every company).

            # 3. Detect sentiment spikes from news & social mention volume
            try:
                sentiment_data = await engine.fetch_sentiment_metrics(ticker, yahoo, redis)
                sentiment_sig = sentiment_data and engine.detect_sentiment_spike(
                    ticker=ticker,
                    current_sentiment=sentiment_data["current_sentiment"],
                    baseline_sentiment=sentiment_data["baseline_sentiment"],
                    mention_volume=sentiment_data["mention_volume"],
                    baseline_volume=sentiment_data["baseline_volume"],
                    timestamp=day_start,  # one spike per stock per day: save_signal_to_db skips the same timestamp
                )
                if sentiment_sig:
                    await save_signal_to_db(db, sentiment_sig)
            except Exception as sent_err:
                logger.warning(f"Error processing sentiment spike for {ticker}: {sent_err}")

            # 4. Detect institutional buying accumulation
            try:
                inst_data = await engine.fetch_institutional_metrics(ticker, yahoo_provider=yahoo)
                inst_sig = engine.detect_institutional_buying(
                    ticker=ticker,
                    institutional_ownership_change=inst_data["ownership_change_pct"],
                    num_institutions_buying=inst_data["num_institutions_buying"],
                )
                if inst_sig:
                    await save_signal_to_db(db, inst_sig)
            except Exception as inst_err:
                logger.warning(f"Error processing institutional accumulation for {ticker}: {inst_err}")

        try:
            from app.services.india_signals import run_india_signals

            logger.info(f"NSE deal and pledge signals: {await run_india_signals(db)}")
        except Exception as india_err:
            logger.warning(f"Error processing NSE deal/pledge signals: {india_err}")

    await redis.aclose()
    logger.info("Signal generation pass completed successfully")


async def run_periodic_signal_processing(interval_seconds: int = 3600) -> None:
    """Background task to periodically fetch SEC filings, market sentiment, and generate signals."""
    import asyncio

    from app.providers.sec import SECProvider
    from app.providers.yahoo import YahooFinanceProvider

    sec = SECProvider()
    yahoo = YahooFinanceProvider()
    engine = SignalEngine()

    logger.info(f"Starting background signal processing every {interval_seconds}s")

    while True:
        try:
            await run_signal_pass_if_leader(sec, yahoo, engine)
        except asyncio.CancelledError:
            logger.info("Background signal processing task cancelled")
            raise
        except Exception as e:
            logger.error(f"Error in background signal processing: {e}", exc_info=True)
            sentry_sdk.capture_exception(e)  # no-op when Sentry is not configured

        await sleep_wall(interval_seconds)

