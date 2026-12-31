"""Market data API endpoints."""

import asyncio
import re
import time
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

import yfinance as yf
from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.clock import utcnow
from app.core.dependencies import CurrentUser, DBSession, RedisClient, enforce_rate_limit
from app.core.logging import get_logger
from app.core.market_hours import quote_fresh
from app.models.stock import Stock
from app.services import exchange_feeds, nse_market, yahoo_market

logger = get_logger(__name__)

router = APIRouter()


class VIXSnapshot(BaseModel):
    """VIX snapshot schema."""

    value: float
    change: float
    change_percent: float
    status: str


class MarketAlert(BaseModel):
    """Market alert schema."""

    id: int
    time: str
    type: str
    text: str


class MarketRegionInfo(BaseModel):
    """Market region summary schema."""

    name: str
    country: str
    index_name: str
    index_value: float
    index_change: str
    vix: float
    status: str  # "OPEN" | "CLOSED"
    # Second exchange benchmark sharing the session, e.g. BSE SENSEX beside NSE NIFTY 50
    secondary_index_name: str | None = None
    secondary_index_value: float | None = None
    secondary_index_change: str | None = None
    trading_hours: str


class MarketStatusResponse(BaseModel):
    """Market status response schema."""

    vix: VIXSnapshot
    alerts: list[MarketAlert]
    us_market: MarketRegionInfo | None = None
    india_market: MarketRegionInfo | None = None


@router.get("/status", response_model=MarketStatusResponse)
async def get_market_status(current_user: CurrentUser) -> MarketStatusResponse:
    """
    Get live market VIX feed, dual-market status (US + India), and macroeconomic alerts.
    """
    quotes = await _get_quotes()
    vix_val, vix_change = quotes["^VIX"]
    india_vix_val, _ = quotes["^INDIAVIX"]
    spx_val, spx_change = quotes["^GSPC"]
    nifty_val, nifty_change = quotes["^NSEI"]
    sensex_val, sensex_change = quotes["^BSESN"]

    vix_snapshot = VIXSnapshot(
        value=vix_val,
        change=vix_change,
        change_percent=_pct(vix_val, vix_change),
        status=_vix_status(vix_val),
    )

    now_utc = datetime.now(UTC)

    from app.core.market_hours import nse_open

    is_nse_open = nse_open(now_utc)

    india_market = MarketRegionInfo(
        name="NSE / BSE",
        country="India",
        index_name="NIFTY 50",
        index_value=nifty_val,
        index_change=f"{_pct(nifty_val, nifty_change):+.2f}%",
        vix=india_vix_val,
        status="OPEN" if is_nse_open else "CLOSED",
        trading_hours="09:15 - 15:30 IST",
        secondary_index_name="SENSEX",
        secondary_index_value=sensex_val,
        secondary_index_change=f"{_pct(sensex_val, sensex_change):+.2f}%",
    )

    ny_now = now_utc.astimezone(ZoneInfo("America/New_York"))
    ny_mins = ny_now.hour * 60 + ny_now.minute
    is_nyse_open = ny_now.weekday() < 5 and (9 * 60 + 30 <= ny_mins <= 16 * 60)

    us_market = MarketRegionInfo(
        name="NYSE / NASDAQ",
        country="United States",
        index_name="S&P 500",
        index_value=spx_val,
        index_change=f"{_pct(spx_val, spx_change):+.2f}%",
        vix=vix_val,
        status="OPEN" if is_nyse_open else "CLOSED",
        trading_hours="09:30 - 16:00 ET",
    )

    return MarketStatusResponse(
        vix=vix_snapshot,
        alerts=_build_alerts(quotes),
        us_market=us_market,
        india_market=india_market,
    )


# Last known levels, used when Yahoo Finance is unreachable.
_FALLBACK_QUOTES: dict[str, tuple[float, float]] = {
    "^VIX": (14.22, 0.0),
    "^INDIAVIX": (16.04, 0.0),
    "^GSPC": (5218.40, 0.0),
    "^NSEI": (22739.85, 0.0),
    "^BSESN": (74671.28, 0.0),
}
_QUOTE_TTL_SECONDS = 60.0
_quote_cache: dict[str, Any] = {"at": 0.0, "quotes": None}


def _fetch_quotes_sync() -> dict[str, tuple[float, float]]:
    """Fetch latest close and day change for each tracked symbol."""
    quotes = dict(_FALLBACK_QUOTES)
    for symbol in _FALLBACK_QUOTES:
        try:
            closes = yf.Ticker(symbol).history(period="5d", interval="1d")["Close"].dropna()
            if len(closes) >= 2:
                last, prev = float(closes.iloc[-1]), float(closes.iloc[-2])
                quotes[symbol] = (round(last, 2), round(last - prev, 2))
        except Exception as e:
            logger.warning(f"Market quote fetch failed for {symbol}: {e}")
    return quotes


async def _get_quotes() -> dict[str, tuple[float, float]]:
    """Return cached quotes, refreshing at most once per TTL."""
    now = time.monotonic()
    if _quote_cache["quotes"] is None or now - _quote_cache["at"] > _QUOTE_TTL_SECONDS:
        _quote_cache["quotes"] = await asyncio.to_thread(_fetch_quotes_sync)
        _quote_cache["at"] = now
    quotes: dict[str, tuple[float, float]] = _quote_cache["quotes"]
    return quotes


def _pct(value: float, change: float) -> float:
    prev = value - change
    return round(change / prev * 100, 2) if prev else 0.0


def _vix_status(vix: float) -> str:
    if vix > 20:
        return "high"
    if vix > 15:
        return "moderate"
    return "low"


def _build_alerts(quotes: dict[str, tuple[float, float]]) -> list[MarketAlert]:
    """Derive macro alerts from the live index and volatility moves."""
    now_str = datetime.now().strftime("%H:%M:%S")
    alerts: list[MarketAlert] = []

    for symbol, label in (("^GSPC", "S&P 500"), ("^NSEI", "NIFTY 50"), ("^BSESN", "SENSEX")):
        value, change = quotes[symbol]
        pct = _pct(value, change)
        if pct >= 0.25:
            alert_type = "BULLISH"
        elif pct <= -0.25:
            alert_type = "BEARISH"
        else:
            alert_type = "NEUTRAL"
        alerts.append(
            MarketAlert(
                id=len(alerts) + 1,
                time=now_str,
                type=alert_type,
                text=f"{label} AT {value:,.2f} ({pct:+.2f}% D/D).",
            )
        )

    for symbol, label in (("^VIX", "US VIX"), ("^INDIAVIX", "INDIA VIX")):
        value, change = quotes[symbol]
        pct = _pct(value, change)
        regime = _vix_status(value).upper()
        alerts.append(
            MarketAlert(
                id=len(alerts) + 1,
                time=now_str,
                type="VOLATILITY" if abs(pct) >= 5 or value > 20 else "NEUTRAL",
                text=f"{label} AT {value:.2f} ({pct:+.2f}%). VOLATILITY REGIME: {regime}.",
            )
        )

    return alerts


DIRECTORY_STALE_AFTER_HOURS = 48


class DataHealthResponse(BaseModel):
    """How old the app's own data is, so a stopped background job can't pass for live numbers."""

    prices_updated_at: datetime | None
    prices_stale: bool
    directory_updated_at: datetime | None
    directory_stale: bool
    tracked: int = 0  # stocks the background jobs maintain
    with_fundamentals: int = 0  # of those, how many have fundamentals so far (a call needs them)
    nse_open: bool = False
    market_state: str = "closed"  # open, pre_open, closed (for the day), holiday or weekend
    last_session: date | None = None  # the latest NSE session that has begun: what "today's" moves belong to
    stock_export_enabled: bool = False
    # Median age of Yahoo's latest trade for held and watched stocks at the last minute-by-minute pass (market hours)
    quote_lag_seconds: float | None = None
    quote_lag_measured_at: str | None = None
    source_refusing: bool = False  # Yahoo is refusing the server right now: prices come from NSE's closes


@router.get("/data-health", response_model=DataHealthResponse)
async def get_data_health(current_user: CurrentUser, db: DBSession) -> DataHealthResponse:
    from datetime import timedelta

    from sqlalchemy import func, select

    from app.core.clock import utcnow
    from app.core.config import settings
    from app.core.market_hours import market_session, nse_open, quote_cutoffs
    from app.models.listed_security import ListedSecurity
    from app.models.stock import Stock
    from app.services.live_prices import last_lag
    from app.services.price_service import yahoo_quiet

    # Prices carry their trade's time, so after the close the newest is hours old by design: stale means older
    # than the last NSE session should have left (30 min while it trades). shortcut: a holiday reads stale, no calendar
    prices = (await db.execute(select(func.max(Stock.price_updated_at)).where(Stock.ticker.like("%.NS")))).scalar()
    directory = (await db.execute(select(func.max(ListedSecurity.updated_at)))).scalar()
    tracked, with_fundamentals = (await db.execute(
        select(func.count(), func.count(Stock.fundamentals_updated_at))
    )).one()
    now = utcnow()
    state, last_session = market_session(now.replace(tzinfo=UTC))
    return DataHealthResponse(
        prices_updated_at=prices,
        prices_stale=prices is not None and prices < quote_cutoffs(now)[0],
        directory_updated_at=directory,
        directory_stale=directory is not None and now - directory > timedelta(hours=DIRECTORY_STALE_AFTER_HOURS),
        tracked=tracked,
        with_fundamentals=with_fundamentals,
        stock_export_enabled=bool(settings.stock_fundamentals_file),
        nse_open=nse_open(),
        market_state=state,
        last_session=last_session,
        quote_lag_seconds=last_lag["median_seconds"],
        quote_lag_measured_at=last_lag["measured_at"],
        source_refusing=yahoo_quiet(),
    )


class IndexQuote(BaseModel):
    name: str
    last: float | None
    change: float | None
    change_pct: float | None


class Breadth(BaseModel):
    advances: int
    declines: int
    unchanged: int


class InstitutionalFlow(BaseModel):
    category: str
    date: str | None
    buy: float | None
    sell: float | None
    net: float | None


class Mover(BaseModel):
    ticker: str
    name: str | None
    price: float
    change_pct: float
    turnover: float | None = None  # last session's traded value (most-traded list)
    market_cap: float | None = None  # rupees
    size: Literal["large", "mid", "small"] | None = None


class SizeMovers(BaseModel):
    gainers: list[Mover]
    losers: list[Mover]


class SectorSummary(BaseModel):
    sector: str
    stocks: int
    avg_change_pct: float
    avg_pe: float | None


class MoodPart(BaseModel):
    label: str
    score: int = Field(description="0 = fearful, 100 = greedy")
    detail: str


class MarketMood(BaseModel):
    """Fear to greed across tracked NSE stocks: today's breadth, trend, 52-week highs vs lows, and momentum."""

    score: int
    zone: Literal["Extreme fear", "Fear", "Neutral", "Greed", "Extreme greed"]
    stocks: int
    parts: list[MoodPart]



class MarketOverviewResponse(BaseModel):
    """None for a section means its source is unavailable right now."""

    indices: list[IndexQuote] | None
    sector_indices: list[IndexQuote] | None
    breadth: Breadth | None
    flows: list[InstitutionalFlow] | None
    gainers: list[Mover]
    losers: list[Mover]
    sectors: list[SectorSummary]
    most_traded: list[Mover] = []
    by_size: dict[str, SizeMovers] = {}  # gainers and losers among large, mid and small caps
    mood: MarketMood | None = None  # None when too few stocks have the numbers


MOOD_MIN_STOCKS = 50  # fewer and one sector's day decides the reading
MOOD_ZONES = ((25, "Extreme fear"), (45, "Fear"), (55, "Neutral"), (75, "Greed"), (101, "Extreme greed"))


def market_mood(stocks: list[Stock]) -> MarketMood | None:
    """Averages four 0-100 readings; each needs MOOD_MIN_STOCKS stocks with that number, else it's left out."""
    now = utcnow()
    parts: list[MoodPart] = []
    moved = [s.price > s.previous_close for s in stocks
             if s.price and s.previous_close and quote_fresh(s.ticker, s.price_updated_at, now)]
    if len(moved) >= MOOD_MIN_STOCKS:
        up = sum(moved)
        parts.append(MoodPart(label="Rising today", score=round(up / len(moved) * 100),
                              detail=f"{up} of {len(moved)} stocks are up on the day"))
    trend = [s.sma200_gap_pct > 0 for s in stocks if s.sma200_gap_pct is not None]
    if len(trend) >= MOOD_MIN_STOCKS:
        above = sum(trend)
        parts.append(MoodPart(label="Above 200-day average", score=round(above / len(trend) * 100),
                              detail=f"{above} of {len(trend)} stocks trade above their 200-day average"))
    ranged = [s for s in stocks if s.from_high_52w_pct is not None and s.from_low_52w_pct is not None]
    if len(ranged) >= MOOD_MIN_STOCKS:
        highs = sum(s.from_high_52w_pct >= -5 for s in ranged)  # type: ignore[operator]
        lows = sum(s.from_low_52w_pct <= 5 for s in ranged)  # type: ignore[operator]
        parts.append(MoodPart(label="Near 52-week highs vs lows",
                              score=round(highs / (highs + lows) * 100) if highs + lows else 50,
                              detail=f"{highs} within 5% of their 52-week high, {lows} within 5% of their low"))
    rsis = sorted(s.rsi_14 for s in stocks if s.rsi_14 is not None)
    if len(rsis) >= MOOD_MIN_STOCKS:
        median = rsis[len(rsis) // 2]
        # RSI 30 (oversold) reads 0, 70 (overbought) reads 100
        parts.append(MoodPart(label="Momentum", score=round(min(max((median - 30) / 40, 0), 1) * 100),
                              detail=f"The middle stock's 14-day RSI is {median:.0f}"))
    if not parts:
        return None
    score = round(sum(p.score for p in parts) / len(parts))
    zone = next(z for cut, z in MOOD_ZONES if score < cut)
    return MarketMood(score=score, zone=zone, stocks=len(stocks), parts=parts)  # type: ignore[arg-type]


MOVERS_SHOWN = 10
# Gainers/losers skip shares that barely traded (a ₹3 stock up 40% on ₹10 lakh of trades)
MOVER_MIN_TURNOVER = 1e7  # ₹1 crore in the last session


# SEBI's size cut-offs by market-cap rank: the top 100 are large caps, the next 150 mid caps, the rest small caps.
# shortcut: ranks today's cap among tracked NSE stocks, where SEBI averages six months over every listed company
SIZE_CUTOFFS = (("large", 100), ("mid", 250))


def size_classes(stocks: list[Stock]) -> dict[str, str]:
    ranked = sorted((s for s in stocks if s.market_cap and s.market_cap > 0), key=lambda s: s.market_cap or 0, reverse=True)
    return {s.ticker: next((name for name, cut in SIZE_CUTOFFS if i < cut), "small") for i, s in enumerate(ranked)}


def _mover(s: Stock, pct: float, sizes: dict[str, str], turnover: float | None = None) -> Mover:
    return Mover(ticker=s.ticker, name=s.name, price=float(s.price or 0), change_pct=pct, turnover=turnover,
                 market_cap=s.market_cap, size=sizes.get(s.ticker))  # type: ignore[arg-type]


def _top(liquid: list[tuple[Stock, float]], sizes: dict[str, str]) -> tuple[list[Mover], list[Mover]]:
    """The biggest risers and fallers of an already sorted (best first) list."""
    return ([_mover(s, p, sizes) for s, p in liquid[:MOVERS_SHOWN] if p > 0],
            [_mover(s, p, sizes) for s, p in reversed(liquid[-MOVERS_SHOWN:]) if p < 0])


def summarize_stocks(stocks: list[Stock]) -> tuple[list[Mover], list[Mover], list[SectorSummary], dict[str, SizeMovers]]:
    """Top movers (overall and per size) and per-sector averages among stocks with a recent price and previous close."""
    sizes = size_classes(stocks)
    moved: list[tuple[Stock, float]] = []
    now = utcnow()
    for s in stocks:
        if s.price and s.previous_close and quote_fresh(s.ticker, s.price_updated_at, now):
            moved.append((s, round((s.price / s.previous_close - 1) * 100, 2)))
    moved.sort(key=lambda m: m[1], reverse=True)

    liquid = [(s, p) for s, p in moved if (s.turnover_1d or 0) >= MOVER_MIN_TURNOVER]
    gainers, losers = _top(liquid, sizes)
    by_size = {}
    for size in ("large", "mid", "small"):
        up, down = _top([(s, p) for s, p in liquid if sizes.get(s.ticker) == size], sizes)
        by_size[size] = SizeMovers(gainers=up, losers=down)

    groups: dict[str, list[tuple[Stock, float]]] = {}
    for s, pct in moved:
        if s.sector:
            groups.setdefault(s.sector, []).append((s, pct))
    sectors = []
    for name, members in groups.items():
        pes = [s.pe_ratio for s, _ in members if s.pe_ratio and s.pe_ratio > 0]
        sectors.append(SectorSummary(
            sector=name,
            stocks=len(members),
            avg_change_pct=round(sum(p for _, p in members) / len(members), 2),
            avg_pe=round(sum(pes) / len(pes), 1) if pes else None,
        ))
    sectors.sort(key=lambda x: x.avg_change_pct, reverse=True)
    return gainers, losers, sectors, by_size


def most_traded(stocks: list[Stock]) -> list[Mover]:
    """Highest traded value in the last session, from the daily technicals snapshot."""
    now = utcnow()
    ranked = sorted(
        (s for s in stocks if s.turnover_1d and s.price and quote_fresh(s.ticker, s.price_updated_at, now)),
        key=lambda s: s.turnover_1d or 0, reverse=True,
    )[:MOVERS_SHOWN]
    sizes = size_classes(stocks)
    return [
        _mover(s, round((s.price / s.previous_close - 1) * 100, 2) if s.price and s.previous_close else 0.0, sizes, s.turnover_1d)
        for s in ranked
    ]


async def _indian_stocks(db: DBSession) -> list[Stock]:
    return list((await db.execute(select(Stock).where(Stock.ticker.like("%.NS")))).scalars().all())


@router.get("/overview", response_model=MarketOverviewResponse)
async def get_market_overview(current_user: CurrentUser, db: DBSession) -> MarketOverviewResponse:
    """Indian market today: indices, breadth, institutional flows, movers and sectors."""
    (feed, flows), quotes = await asyncio.gather(nse_market.market_feeds(), _get_quotes())
    feed = feed or await yahoo_market.market_feed()  # NSE blocks cloud servers; Yahoo still gives the index levels
    indices = feed["headline"] if feed else None
    # Sensex is not on NSE; skip it rather than show the fallback level when Yahoo is unreachable
    sensex = quotes["^BSESN"]
    if indices is not None and sensex != _FALLBACK_QUOTES["^BSESN"]:
        indices = [{"name": "SENSEX", "last": sensex[0], "change": sensex[1], "change_pct": _pct(*sensex)}, *indices]
    stocks = await _indian_stocks(db)
    gainers, losers, sectors, by_size = summarize_stocks(stocks)
    return MarketOverviewResponse(
        indices=indices,
        sector_indices=feed["sectors"] if feed else None,
        breadth=feed["breadth"] if feed else None,
        flows=flows,
        gainers=gainers,
        losers=losers,
        sectors=sectors,
        most_traded=most_traded(stocks),
        by_size=by_size,
        mood=market_mood(stocks),
    )


class EarningsEvent(BaseModel):
    ticker: str
    company: str | None
    date: str
    detail: str | None


class CorporateAction(BaseModel):
    ticker: str
    company: str | None
    subject: str | None
    kind: str
    ex_date: str | None
    record_date: str | None


class IpoIssue(BaseModel):
    symbol: str | None
    company: str | None
    status: str
    start_date: str | None
    end_date: str | None
    listing_date: str | None
    price: str | None
    segment: str | None
    subscribed_times: float | None
    document_url: str | None = None  # the SEBI filing, when the issue comes from SEBI's RHP list
    analysable: bool = True  # the AI analysis needs NSE's IPO details, which the server can't reach
    filing_id: str | None = None  # SEBI's number for the RHP: its facts are at /market/ipos/filings/{filing_id}


class MarketEventsResponse(BaseModel):
    """None for a section means its source is unavailable right now."""

    earnings: list[EarningsEvent] | None
    corporate_actions: list[CorporateAction] | None
    ipos: list[IpoIssue] | None


@router.get("/events", response_model=MarketEventsResponse)
async def get_market_events(current_user: CurrentUser, db: DBSession) -> MarketEventsResponse:
    """Upcoming results, corporate actions and IPOs from NSE. When NSE's API refuses (it blocks cloud servers), results
    dates and corporate actions come from the exchanges' RSS feeds and Yahoo, IPOs from SEBI's prospectus list and NSE's
    listing dates."""
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    events = await nse_market.event_feeds(today)
    if events["earnings"] is None:
        events["earnings"] = await exchange_feeds.upcoming_results(db, today)
    if events["corporate_actions"] is None:
        events["corporate_actions"] = await exchange_feeds.corporate_actions(db, today)
    if events["ipos"] is None:
        from app.services.ipo_feeds import ipos

        events["ipos"] = await ipos(today)
    return MarketEventsResponse(**events)


class ThemeMember(BaseModel):
    ticker: str
    name: str | None
    change_pct: float | None
    return_1y_pct: float | None


class Theme(BaseModel):
    name: str
    members: list[ThemeMember]
    avg_change_pct: float | None


@router.get("/themes", response_model=list[Theme])
async def get_market_themes(current_user: CurrentUser, db: DBSession) -> list[Theme]:
    """Theme baskets from NSE index constituents, with today's move for the stocks we track."""
    baskets = await nse_market.theme_members()
    tracked = {s.ticker: s for s in await _indian_stocks(db)}
    themes = []
    for name, members in baskets.items():
        rows = []
        for m in members:
            s = tracked.get(m["ticker"])
            pct = round((s.price / s.previous_close - 1) * 100, 2) if s and s.price and s.previous_close else None
            rows.append(ThemeMember(ticker=m["ticker"], name=m["name"], change_pct=pct,
                                    return_1y_pct=s.return_1y_pct if s else None))
        moves = [r.change_pct for r in rows if r.change_pct is not None]
        themes.append(Theme(name=name, members=rows,
                            avg_change_pct=round(sum(moves) / len(moves), 2) if moves else None))
    return themes


class ListedIpo(BaseModel):
    symbol: str
    company: str | None
    listing_date: str
    issue_price: float  # NSE's previous close on listing day: the issue price (a demerger's base price)
    listing_open: float
    listing_close: float
    listing_gain_pct: float
    price: float | None
    return_pct: float | None


@router.get("/ipos/listed", response_model=list[ListedIpo] | None)
async def get_listed_ipos(current_user: CurrentUser, db: DBSession, redis: RedisClient) -> list[dict] | None:
    """Listings of the last 90 days: issue price, listing-day open and close, and the return since. None when NSE's
    archive can't be read."""
    import json

    from app.services.ipo_feeds import listed_performance
    from app.services.nse_closes import closes_before

    if cached := await redis.get("ipo-listed:v1"):
        listed: list[dict] = json.loads(cached)
        return listed
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    latest = await closes_before(today + timedelta(days=1))
    rows = (await db.execute(select(Stock.ticker, Stock.price).where(Stock.ticker.like("%.NS"), Stock.price > 0))).all()
    latest |= {t: float(p) for t, p in rows}  # the app's own (live) price wins over the last close
    result = await listed_performance(redis, today, latest)
    if result is not None:
        await redis.set("ipo-listed:v1", json.dumps(result), ex=3600)
    return result


IPO_FILING_TTL = 30 * 86400  # an RHP never changes; a correction is filed as an addendum


@router.get("/ipos/filings/{filing_id}")
async def get_ipo_filing(filing_id: str, current_user: CurrentUser, redis: RedisClient) -> dict[str, Any]:
    """Dates, offer, reservation, financials, peers and allotment links read from one RHP on SEBI's list, with the
    checks that verified them. Only filings on SEBI's current list are read."""
    import json

    from app.services.ipo_feeds import sebi_filing
    from app.services.ipo_prospectus import prospectus

    if not re.fullmatch(r"\d{3,9}", filing_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Not a SEBI filing number")
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    filing = await sebi_filing(filing_id, today)
    if filing is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="That filing isn't on SEBI's list of recent prospectuses")
    key = f"ipo-prospectus:v2:{filing_id}"  # v2: EPS, worked-out ratios and flags
    if cached := await redis.get(key):
        facts = json.loads(cached)
    else:
        await enforce_rate_limit(redis, f"ipo-analysis:{current_user['id']}", IPO_ANALYSES_PER_HOUR, 3600)
        try:
            facts = await prospectus(filing["document_url"])
        except LookupError as e:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
        await redis.set(key, json.dumps(facts), ex=IPO_FILING_TTL)
    planned = next((t["date"] for t in facts.get("timeline", []) if t["key"] == "listing"), None)
    listed = filing["listed"]
    if listed and planned:
        late = (date.fromisoformat(listed["listing_date"]) - date.fromisoformat(planned)).days
        facts["checks"] = [*facts.get("checks", []), {"name": "Listed on NSE on the date the prospectus planned"
                           + ("" if late == 0 else f" (it was {abs(late)} day{'s' if abs(late) != 1 else ''} {'late' if late > 0 else 'early'})"),
                           "ok": late == 0}]
    return {"company": filing["company"], "document_url": filing["document_url"], "filed": filing["status"],
            "listed": listed, **facts}


class IpoAnalysisResponse(BaseModel):
    """AI read of an IPO from NSE's issue data and its prospectus. Not investment advice."""

    issue: dict[str, Any]
    summary: str
    financials: str
    valuation: str
    pros: list[str]
    cons: list[str]
    recommendation: str | None  # Apply | Apply for listing gains | Avoid
    reasoning: str
    confidence: float | None
    read_prospectus: bool
    cached: bool = False


IPO_ANALYSIS_TTL = 6 * 3600  # demand changes daily while bidding; the prospectus doesn't
IPO_ANALYSES_PER_HOUR = 10  # each fresh one is a paid model call on the server's key


IPO_COMPANY_TTL = 7 * 86400  # the prospectus doesn't change
IPO_COMPANY_READS_PER_HOUR = 20  # each uncached one downloads and reads a prospectus of several hundred pages


def _nse_symbol(symbol: str) -> str:
    symbol = symbol.upper()
    if not re.fullmatch(r"[A-Z0-9&-]{1,20}", symbol):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Not an NSE symbol")
    return symbol


async def _issue_detail(symbol: str, series: str) -> dict:
    from app.services.ipo_analysis import DETAIL_PATH, DETAIL_TTL

    detail = await nse_market.nse_json(DETAIL_PATH.format(symbol=symbol, series=series), DETAIL_TTL)
    if not isinstance(detail, dict) or not detail.get("issueInfo"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=f"NSE has no IPO details for {symbol}")
    return detail


@router.get("/ipos/{symbol}/issue")
async def get_ipo_issue(symbol: str, current_user: CurrentUser, series: Literal["EQ", "SME"] = Query("EQ")) -> dict[str, Any]:
    """The issue's terms, dates, schedule after closing, subscription by category and contacts, straight from NSE's
    issue data: no prospectus read and no model call, so the page can show it at once."""
    from app.services.ipo_analysis import issue_facts

    return issue_facts(await _issue_detail(_nse_symbol(symbol), series))


@router.get("/ipos/{symbol}/company")
async def get_ipo_company(symbol: str, current_user: CurrentUser, redis: RedisClient, series: Literal["EQ", "SME"] = Query("EQ")) -> dict[str, Any]:
    """Registered office, contacts, promoters and a short business overview, read from the RHP NSE links (cached a week)."""
    import json

    from app.services.ipo_analysis import _info, company_profile, fetch_rhp_pages

    symbol = _nse_symbol(symbol)
    key = f"ipo-company:{symbol}:{series}"
    if cached := await redis.get(key):
        return dict(json.loads(cached))
    await enforce_rate_limit(redis, f"ipo-company:{current_user['id']}", IPO_COMPANY_READS_PER_HOUR, 3600)
    pages = await fetch_rhp_pages(_info(await _issue_detail(symbol, series)).get("Red Herring Prospectus"))
    if not pages:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="NSE's copy of the prospectus couldn't be read")
    profile = company_profile(pages)
    await redis.set(key, json.dumps(profile), ex=IPO_COMPANY_TTL)
    return profile


@router.get("/ipos/{symbol}/analysis", response_model=IpoAnalysisResponse)
async def get_ipo_analysis(
    symbol: str,
    current_user: CurrentUser,
    redis: RedisClient,
    series: Literal["EQ", "SME"] = Query("EQ"),
    filing_id: str | None = Query(None, pattern=r"^\d{3,9}$"),
) -> IpoAnalysisResponse:
    """Pros, cons and Apply / Apply for listing gains / Avoid for one NSE IPO (cached for 6 hours). With the issue's
    SEBI `filing_id`, an already-read prospectus gives the P/E (never a new read: that's another paid call)."""
    import json

    from app.services.ipo_analysis import analyze_ipo

    symbol = symbol.upper()
    if not re.fullmatch(r"[A-Z0-9&-]{1,20}", symbol):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Not an NSE symbol")
    key = f"ipo-analysis:{symbol}:{series}"
    if cached := await redis.get(key):
        return IpoAnalysisResponse(**json.loads(cached), cached=True)
    await enforce_rate_limit(redis, f"ipo-analysis:{current_user['id']}", IPO_ANALYSES_PER_HOUR, 3600)
    try:
        facts = await redis.get(f"ipo-prospectus:v2:{filing_id}") if filing_id else None
        result = await analyze_ipo(symbol, series, json.loads(facts) if facts else None)
    except LookupError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
    await redis.set(key, json.dumps(result), ex=IPO_ANALYSIS_TTL)
    return IpoAnalysisResponse(**result)


class Filing(BaseModel):
    id: int | None = None  # set on filings kept from the RSS feeds; needed to ask for a summary
    ticker: str
    company: str | None
    category: str | None
    summary: str | None
    filed_at: str | None
    pdf_url: str | None
    # AI summary: made on arrival for held or watched stocks, on request for others
    headline: str | None = None
    hook: str | None = None
    sentiment: str | None = None
    ai_summary: str | None = None


def parse_announcements(rows: list[dict]) -> list[Filing]:
    """NSE corporate announcements, newest first."""
    out = []
    for r in rows:
        when = r.get("sort_date") or r.get("an_dt")
        out.append(Filing(
            ticker=f"{r.get('symbol')}.NS", company=r.get("sm_name"), category=r.get("desc"),
            summary=r.get("attchmntText"), filed_at=str(when) if when else None,
            pdf_url=r.get("attchmntFile") if str(r.get("attchmntFile") or "").startswith("https://") else None,
        ))
    return sorted(out, key=lambda f: f.filed_at or "", reverse=True)


@router.get("/filings", response_model=list[Filing] | None)
async def get_filings(current_user: CurrentUser, db: DBSession, days: int = Query(1, ge=1, le=7)) -> list[Filing] | None:
    """Exchange announcements over the last `days`: NSE's API, else what we've kept from NSE's and BSE's RSS feeds."""
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    start = today - timedelta(days=days - 1)
    path = f"api/corporate-announcements?index=equities&from_date={start:%d-%m-%Y}&to_date={today:%d-%m-%Y}"
    data = await nse_market.nse_json(path, ttl=180)
    rows = data if isinstance(data, list) else (data.get("data") if isinstance(data, dict) else None)
    if isinstance(rows, list):
        return parse_announcements(rows)
    return [Filing(**f) for f in await exchange_feeds.filings(db, days, today)]


@router.post("/filings/{filing_id}/summary", response_model=Filing)
async def summarise_filing(filing_id: int, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> Filing:
    """AI summary of one kept filing, made once and saved, so asking again costs nothing."""
    from app.models.exchange_filing import ExchangeFiling

    filing = await db.get(ExchangeFiling, filing_id)
    if filing is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Filing not found")
    if not filing.ai_headline:  # each new summary is a model call; cap them per user
        await enforce_rate_limit(redis, f"filing-summary:{current_user['id']}", limit=60, window_seconds=3600)
    await exchange_feeds.summarize(db, [filing])
    if not filing.ai_headline:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The filing's document couldn't be read")
    return Filing(**exchange_feeds.filing_row(filing))


class DeclaredResult(BaseModel):
    ticker: str
    name: str | None
    sector: str | None
    market_cap: float | None
    quarter_end: str
    filed_at: str
    consolidated: bool
    revenue: float | None
    profit: float | None
    eps: float | None
    revenue_yoy_pct: float | None
    profit_yoy_pct: float | None
    revenue_qoq_pct: float | None
    profit_qoq_pct: float | None
    pdf_url: str | None


@router.get("/earnings", response_model=list[DeclaredResult])
async def get_declared_results(current_user: CurrentUser, db: DBSession, days: int = Query(45, ge=1, le=120)) -> list[dict]:
    """Results declared by tracked NSE stocks, newest first, with growth against a year and a quarter ago."""
    from app.services.earnings import declared_results

    return await declared_results(db, days)


class Concall(BaseModel):
    ticker: str
    company: str | None
    kind: Literal["transcript", "recording", "schedule"]
    summary: str | None
    filed_at: str | None
    pdf_url: str | None


class ConcallSegment(BaseModel):
    name: str
    revenue: str = ""  # figures as the call stated them, with units and period
    growth: str = ""
    margin: str = ""


class ConcallKpi(BaseModel):
    name: str
    value: str = ""
    change: str = ""


class ConcallSummary(Concall):
    quarter: str
    tone: Literal["Positive", "Neutral", "Cautious"] | None
    guidance: str
    highlights: list[str]
    concerns: list[str]
    segments: list[ConcallSegment] = []
    kpis: list[ConcallKpi] = []
    cached: bool = False


CONCALL_SUMMARY_TTL = 30 * 24 * 3600  # a transcript never changes; a newer one gets a new key
CONCALL_SUMMARIES_PER_HOUR = 10  # each fresh one is a paid model call on the server's key


@router.get("/concalls", response_model=list[Concall] | None)
async def get_concalls(current_user: CurrentUser, db: DBSession, days: int = Query(7, ge=1, le=30)) -> list[dict] | None:
    """Earnings-call schedules, recordings and transcripts: NSE's API, else the exchanges' RSS feeds we've kept."""
    from app.services.concalls import recent_concalls

    calls = await recent_concalls(days)
    if calls is not None:
        return calls
    return await exchange_feeds.concalls(db, days, datetime.now(ZoneInfo("Asia/Kolkata")).date())


@router.get("/concalls/{symbol}/summary", response_model=ConcallSummary)
async def get_concall_summary(symbol: str, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> ConcallSummary:
    """AI summary of the company's newest transcript: tone, guidance, highlights and concerns."""
    import hashlib
    import json

    from app.services.concalls import (
        WINDOW_DAYS,
        latest_transcript,
        store_summary,
        stored_summary,
        summarize_call,
    )

    symbol = symbol.upper().removesuffix(".NS")
    if not re.fullmatch(r"[A-Z0-9&-]{1,20}", symbol):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Not an NSE symbol")
    try:
        call = await latest_transcript(symbol)
    except RuntimeError as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
    if call is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=f"No transcript from {symbol} in the last {WINDOW_DAYS} days")
    key = "concall-summary:v2:" + hashlib.sha256(call["pdf_url"].encode()).hexdigest()[:32]  # v2 adds segments and KPIs
    if cached := await redis.get(key):
        return ConcallSummary(**json.loads(cached), cached=True)
    if kept := await stored_summary(db, call["ticker"], call["pdf_url"]):  # the filing watch already paid for it
        return ConcallSummary(**{**call, **kept}, cached=True)
    await enforce_rate_limit(redis, f"concall-summary:{current_user['id']}", CONCALL_SUMMARIES_PER_HOUR, 3600)
    try:
        result = await summarize_call(call)
    except LookupError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
    await redis.set(key, json.dumps(result), ex=CONCALL_SUMMARY_TTL)
    await store_summary(db, call["ticker"], call["pdf_url"], result)
    return ConcallSummary(**result)


class SegmentQuarter(BaseModel):
    quarter: str
    filed_at: datetime
    pdf_url: str
    segments: list[ConcallSegment]
    kpis: list[ConcallKpi]


@router.get("/segments/{ticker}", response_model=list[SegmentQuarter])
async def get_segment_history(ticker: str, current_user: CurrentUser, db: DBSession) -> list[dict]:
    """Segment and KPI figures from the stock's stored earnings-call summaries, newest quarter first."""
    from app.services.concalls import segment_history

    if not re.fullmatch(r"[A-Za-z0-9&.^-]{1,20}", ticker):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Not a ticker")
    return await segment_history(db, ticker.upper())


class Deal(BaseModel):
    ticker: str
    company: str | None
    deal_date: str
    kind: Literal["bulk", "block"]
    client: str
    side: Literal["BUY", "SELL"]
    quantity: float
    price: float
    value: float


@router.get("/deals", response_model=list[Deal])
async def get_deals(current_user: CurrentUser, db: DBSession, days: int = Query(7, ge=1, le=90)) -> list[Deal]:
    """NSE bulk and block deals kept since tracking began, newest and largest first."""
    from app.models.large_deal import LargeDeal

    since = datetime.now(ZoneInfo("Asia/Kolkata")).date() - timedelta(days=days - 1)
    rows = (await db.execute(
        select(LargeDeal).where(LargeDeal.deal_date >= since)
        .order_by(LargeDeal.deal_date.desc(), (LargeDeal.quantity * LargeDeal.price).desc())
    )).scalars().all()
    # A block trade big enough to be a bulk deal is in both NSE files: show it once, as a block deal
    seen: dict[tuple, LargeDeal] = {}
    for d in rows:
        key = (d.deal_date, d.symbol, d.client, d.side, d.quantity, d.price)
        if key not in seen or d.kind == "block":
            seen[key] = d
    return [
        Deal(ticker=f"{d.symbol}.NS", company=d.company, deal_date=d.deal_date.isoformat(), kind=d.kind,
             client=d.client, side=d.side, quantity=d.quantity, price=d.price, value=d.quantity * d.price)
        for d in seen.values()
    ]


class IndexSummary(BaseModel):
    name: str
    category: str
    last: float | None
    change_pct: float | None
    pe: float | None
    pb: float | None
    dividend_yield: float | None
    year_high: float | None
    year_low: float | None
    return_30d: float | None
    return_1y: float | None
    advances: int | None
    declines: int | None


class IndexMember(BaseModel):
    ticker: str
    name: str | None
    sector: str | None
    price: float | None
    change_pct: float | None
    pe: float | None
    market_cap: float | None
    return_1y_pct: float | None


class IndexDetail(BaseModel):
    index: IndexSummary | None
    members: list[IndexMember] | None  # None: NSE publishes no constituent list for this index


class Etf(BaseModel):
    symbol: str
    underlying: str | None
    category: str
    price: float | None
    change_pct: float | None
    nav: float | None
    premium_pct: float | None
    traded_value: float | None
    year_high: float | None
    year_low: float | None
    return_30d: float | None
    return_1y: float | None


@router.get("/indices", response_model=list[IndexSummary] | None)
async def get_indices(current_user: CurrentUser) -> list[dict] | None:
    """Every NSE index: level, P/E, P/B, dividend yield, 52-week range, returns, breadth. When NSE refuses (it blocks
    cloud servers), the main indices from Yahoo without NSE's valuation and breadth; None when both are down."""
    return await nse_market.index_list() or await yahoo_market.index_list()


@router.get("/indices/{name}", response_model=IndexDetail)
async def get_index(name: str, current_user: CurrentUser, db: DBSession) -> IndexDetail:
    """One index with its constituents and our data for each (price, P/E, 1-year return)."""
    name = name.strip().upper()
    if not re.fullmatch(r"[A-Z0-9 &:/().-]{2,60}", name):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Not an index name")
    summaries, members = await asyncio.gather(nse_market.index_list(), nse_market.index_members(name))
    summaries = summaries or await yahoo_market.index_list()
    summary = next((i for i in summaries or [] if i["name"].upper() == name), None)
    if summary is None and summaries is not None and members is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=f"NSE has no index called {name}")
    rows = None
    if members is not None:
        stocks = {s.ticker: s for s in (await db.execute(
            select(Stock).where(Stock.ticker.in_([m["ticker"] for m in members]))
        )).scalars()}
        rows = []
        for m in members:
            s = stocks.get(m["ticker"])
            rows.append(IndexMember(
                ticker=m["ticker"], name=m["name"], sector=s.sector if s else None, price=s.price if s else None,
                change_pct=round((s.price / s.previous_close - 1) * 100, 2) if s and s.price and s.previous_close else None,
                pe=s.pe_ratio if s else None, market_cap=s.market_cap if s else None,
                return_1y_pct=s.return_1y_pct if s else None,
            ))
        rows.sort(key=lambda r: r.market_cap or 0, reverse=True)
    return IndexDetail(index=IndexSummary(**summary) if summary else None, members=rows)


@router.get("/etfs", response_model=list[Etf] | None)
async def get_etfs(current_user: CurrentUser, db: DBSession) -> list[dict] | None:
    """Every NSE ETF, most traded first. When NSE refuses, every ETF in our directory priced from Yahoo with its AMFI
    NAV (no traded value); None when both are down."""
    return await nse_market.etf_list() or await yahoo_market.etf_list(db)
