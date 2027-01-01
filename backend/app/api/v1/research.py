"""Research API endpoints."""


import re
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.core.clock import utcnow
from app.core.config import settings
from app.core.dependencies import CurrentUser, DBSession, RedisClient, enforce_rate_limit
from app.core.logging import get_logger
from app.core.market_hours import last_close_cutoff, quote_cutoffs, quote_fresh
from app.services.research_engine import ResearchEngine
from app.services.screen_formula import parse as parse_formula

logger = get_logger(__name__)

router = APIRouter()
research_engine = ResearchEngine()


class ResearchReportResponse(BaseModel):
    """Research report response schema."""

    ticker: str
    summary: str
    key_insights: list[str]
    strengths: list[str]
    weaknesses: list[str]
    opportunities: list[str]
    threats: list[str]
    confidence_score: float
    outlook_score: float | None = None  # absent on reports from before the outlook existed
    generated_at: datetime | None = None


class StockSearchItem(BaseModel):
    """Stock item schema for explorer list."""

    ticker: str
    name: str
    price: str
    cap: str
    risk: float | None
    signal: str
    status: str
    change_pct: float | None = None
    price_updated_at: datetime | None = None
    price_stale: bool = False
    sector: str | None = None
    pe: float | None = None
    beta: float | None = None
    roe_pct: float | None = None
    debt_to_equity: float | None = None
    revenue_growth_pct: float | None = None
    profit_margin_pct: float | None = None
    dividend_yield_pct: float | None = None
    return_1y_pct: float | None = None
    roce_pct: float | None = None
    revenue_cagr_3y_pct: float | None = None
    profit_cagr_3y_pct: float | None = None
    promoter_pct: float | None = None
    promoter_change_pp: float | None = None
    rsi_14: float | None = None
    sma50_gap_pct: float | None = None
    sma200_gap_pct: float | None = None
    from_high_52w_pct: float | None = None
    from_low_52w_pct: float | None = None
    turnover_1d: float | None = None
    turnover_20d: float | None = None
    exchange: str | None = None
    tracked: bool = True  # False: directory-only, no price or scores until someone opens it
    call: str | None = None  # Buy / Hold / Avoid from the stock's numbers (moderate profile, no signals)
    strength: int | None = None  # 0-100: share of tracked NSE stocks this one beat over the past year


def _currency(ticker: str) -> str:
    return "₹" if ticker.upper().endswith((".NS", ".BO")) else "$"


def format_price(value: float | None, ticker: str) -> str:
    """Display price in the listing currency, e.g. $189.42 / ₹1,215.40."""
    return f"{_currency(ticker)}{value:,.2f}" if value is not None else "N/A"


def format_market_cap(value: float | None, ticker: str) -> str:
    """Market cap the way readers expect it: rupees in crore (lakh crore when huge), dollars in T/B/M."""
    if value is None:
        return "N/A"
    if _currency(ticker) == "₹":
        crore = value / 1e7
        if crore >= 1e5:
            return f"₹{crore / 1e5:.2f} L Cr"
        return f"₹{crore:,.0f} Cr" if crore >= 100 else f"₹{crore:,.1f} Cr"
    for divisor, suffix in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if value >= divisor:
            return f"{_currency(ticker)}{value / divisor:.2f}{suffix}"
    return f"{_currency(ticker)}{value:,.0f}"


def _directory_item(d: Any) -> StockSearchItem:
    """Explorer row for an untracked listing: end-of-day price where the exchange file has one."""
    change = round((d.close / d.prev_close - 1) * 100, 2) if d.close and d.prev_close else None
    return StockSearchItem(
        ticker=d.ticker, name=d.name, price=format_price(d.close, d.ticker), cap="N/A", risk=None,
        signal="Unrated", status="neutral" if not change else "up" if change > 0 else "down", change_pct=change,
        price_updated_at=datetime.combine(d.price_date, datetime.min.time()) if d.price_date else None,
        price_stale=d.close is not None,
        exchange=d.exchange, tracked=False,
    )


def to_search_item(stock: Any) -> StockSearchItem:
    """Explorer row for a Stock record."""
    from app.services.stock_call import live_data_call, sourced_for

    result = live_data_call(stock)
    call = result.verdict
    if sourced_for(stock.ticker):
        from app.providers.stock_fundamentals import METRICS

        by_label = {item.label: item.value for item in result.inputs if item.state == "used"}

        def metric(key: str) -> float | None:
            return by_label.get(METRICS[key])
    else:
        def metric(key: str) -> float | None:
            return cast(float | None, getattr(stock, key))
    sig_str = "Unrated"
    if stock.research_score is not None:
        sig_str = "Neutral"
        if stock.research_score >= 88:
            sig_str = "Strong"
        elif stock.research_score >= 70:
            sig_str = "High"
        elif stock.research_score < 40:
            sig_str = "Weak"

    fresh = quote_fresh(stock.ticker, stock.price_updated_at, utcnow())
    change_pct = (
        round((stock.price / stock.previous_close - 1) * 100, 2)
        if fresh and stock.price and stock.previous_close
        else None
    )
    return StockSearchItem(
        ticker=stock.ticker,
        name=stock.name or stock.ticker,
        price=format_price(stock.price, stock.ticker),
        cap=format_market_cap(stock.market_cap, stock.ticker),
        risk=stock.risk_score,
        signal=sig_str,
        status="neutral" if not change_pct else "up" if change_pct > 0 else "down",
        change_pct=change_pct,
        price_updated_at=stock.price_updated_at,
        price_stale=stock.price is not None and not fresh,
        sector=stock.sector,
        pe=metric("pe_ratio"),
        beta=stock.beta,
        roe_pct=metric("roe_pct"),
        debt_to_equity=metric("debt_to_equity"),
        revenue_growth_pct=metric("revenue_growth_pct"),
        profit_margin_pct=metric("profit_margin_pct"),
        dividend_yield_pct=metric("dividend_yield_pct"),
        return_1y_pct=metric("return_1y_pct"),
        roce_pct=metric("roce_pct"),
        revenue_cagr_3y_pct=metric("revenue_cagr_3y_pct"),
        profit_cagr_3y_pct=metric("profit_cagr_3y_pct"),
        promoter_pct=stock.promoter_pct,
        promoter_change_pp=metric("promoter_change_pp"),
        rsi_14=stock.rsi_14,
        sma50_gap_pct=stock.sma50_gap_pct,
        sma200_gap_pct=stock.sma200_gap_pct,
        from_high_52w_pct=stock.from_high_52w_pct,
        from_low_52w_pct=stock.from_low_52w_pct,
        turnover_1d=stock.turnover_1d,
        turnover_20d=stock.turnover_20d,
        call=None if call == "Unrated" else call,
    )


class StockSearchListResponse(BaseModel):
    """Stock search list response schema."""

    stocks: list[StockSearchItem]
    total_count: int


@router.get("/stocks/search", response_model=StockSearchListResponse)
async def search_stocks(
    current_user: CurrentUser,
    db: DBSession,
    query: str | None = None,
    market: str | None = None,
    pe_min: float | None = None,
    pe_max: float | None = None,
    beta_min: float | None = None,
    beta_max: float | None = None,
    risk_min: float | None = None,
    risk_max: float | None = None,
    signals: str | None = None,
    roe_min: float | None = None,
    debt_to_equity_max: float | None = None,
    revenue_growth_min: float | None = None,
    profit_margin_min: float | None = None,
    dividend_yield_min: float | None = None,
    return_1y_min: float | None = None,
    strength_min: Annotated[int | None, Query(ge=0, le=100)] = None,
    roce_min: float | None = None,
    revenue_cagr_3y_min: float | None = None,
    profit_cagr_3y_min: float | None = None,
    promoter_min: float | None = None,
    promoter_change_min: float | None = None,
    rsi_min: float | None = None,
    rsi_max: float | None = None,
    sma50_gap_min: float | None = None,
    sma50_gap_max: float | None = None,
    sma200_gap_min: float | None = None,
    sma200_gap_max: float | None = None,
    from_high_min: float | None = None,
    from_low_max: float | None = None,
    turnover_min_cr: float | None = None,
    market_cap_min_cr: float | None = None,
    market_cap_max_cr: float | None = None,
    sector: str | None = None,
    industry: str | None = None,
    formula: Annotated[str | None, Query(max_length=300, description="e.g. roe > 15 and pe < 20; see /stocks/formula-fields")] = None,
    sort: Annotated[str | None, Query(pattern=r"^-?(ticker|market_cap|pe|roe|roce|revenue_growth|revenue_cagr_3y|profit_cagr_3y|profit_margin|dividend_yield|return_1y|promoter|promoter_change|risk|rsi|turnover|from_high|strength)$")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    track: bool = False,
) -> StockSearchListResponse:
    """
    Search stocks with criteria filters and optional market region.

    Tracked stocks come first, ordered by ticker. Without data filters (P/E, beta, risk,
    signals) the list continues into the directory of every listed NSE/BSE/US security.
    `track=true` (the stock page) starts tracking an exact-ticker directory hit.
    `total_count` is the number of matches before paging.
    """
    from sqlalchemy import and_, case, func, or_, select

    from app.core.config import settings
    from app.models.listed_security import ListedSecurity
    from app.models.signal import Signal
    from app.models.stock import Stock
    from app.services.stock_call import max_input_age

    if track and query and await db.get(Stock, query.strip().upper()) is None:
        if await db.get(ListedSecurity, query.strip().upper()) is not None:
            from app.services.stock_lookup import get_or_track_stock

            if await get_or_track_stock(db, query.strip().upper()) is not None:
                await db.commit()

    # A tracked ticker no exchange lists any more (delisted, renamed after a demerger) would show up
    # next to its successor, so search skips it; its page still opens by URL
    stmt = select(Stock).where(
        or_(Stock.ticker.in_(select(ListedSecurity.ticker)), ~select(ListedSecurity.ticker).exists())
    )
    # Search offers shares and ETFs: not government securities or gold bonds (ISIN IN0...) or partly paid lines
    directory = select(ListedSecurity).where(
        ~func.coalesce(ListedSecurity.isin, "").like("IN0%"), ~ListedSecurity.name.ilike("%partly paid%"))

    # Market region filter (US vs India)
    if market:
        m = market.strip().lower()
        if m in ("in", "india", "nse", "bse"):
            stmt = stmt.where(or_(Stock.ticker.ilike("%.NS"), Stock.ticker.ilike("%.BO")))
            directory = directory.where(ListedSecurity.exchange.in_(["NSE", "BSE"]))
        elif m in ("us", "usa", "nyse", "nasdaq"):
            stmt = stmt.where(and_(~Stock.ticker.ilike("%.NS"), ~Stock.ticker.ilike("%.BO")))
            directory = directory.where(ListedSecurity.exchange.not_in(["NSE", "BSE"]))

    # 1. Join with signals if signal filters applied
    if signals:
        signal_list = [s.strip().lower() for s in signals.split(",") if s.strip()]
        if signal_list:
            mapped_types = []
            for s in signal_list:
                if "inflow" in s or "institutional" in s:
                    mapped_types.append("institutional_buying")
                elif "insider" in s:
                    mapped_types.append("insider_buying")
                elif "options" in s or "vol" in s or "sentiment" in s:
                    mapped_types.append("sentiment_spike")

            if mapped_types:
                sig_stmt = select(Signal.ticker).where(Signal.signal_type.in_(mapped_types))
                sig_res = await db.execute(sig_stmt)
                matching_tickers = set(sig_res.scalars().all())
                stmt = stmt.where(Stock.ticker.in_(matching_tickers))

    def metric(key: str) -> Any:
        legacy = getattr(Stock, key)
        if not settings.stock_fundamentals_file:
            return legacy
        today = utcnow().date()
        observed = Stock.sourced_fundamentals[key]["as_of"].as_string()
        return case(
            (~or_(Stock.ticker.like("%.NS"), Stock.ticker.like("%.BO")), legacy),
            (observed.between((today - timedelta(days=max_input_age(key))).isoformat(), today.isoformat()),
             Stock.sourced_fundamentals[key]["value"].as_float()),
            else_=None,
        )

    # 1-year return as a percentile among tracked NSE stocks (the relative-strength rating idea), ranked over the whole
    # list in one window pass; joined only to sort or filter by it
    nse_return = metric("return_1y_pct")
    strength_q = select(Stock.ticker.label("ticker"),
                        func.round(func.percent_rank().over(order_by=nse_return) * 100).label("strength")
                        ).where(Stock.ticker.like("%.NS"), nse_return.is_not(None)).subquery()
    by_strength = strength_min is not None or (sort or "").lstrip("-") == "strength"
    if by_strength:
        stmt = stmt.join(strength_q, strength_q.c.ticker == Stock.ticker)
    if strength_min is not None:
        stmt = stmt.where(strength_q.c.strength >= strength_min)
    if query:
        stmt = stmt.where(or_(Stock.ticker.ilike(f"%{query}%"), Stock.name.ilike(f"%{query}%")))
    if pe_min is not None:
        stmt = stmt.where(metric("pe_ratio") >= pe_min)
    if pe_max is not None:
        stmt = stmt.where(metric("pe_ratio") <= pe_max)
    if beta_min is not None:
        stmt = stmt.where(Stock.beta >= beta_min)
    if beta_max is not None:
        stmt = stmt.where(Stock.beta <= beta_max)
    if risk_min is not None:
        stmt = stmt.where(Stock.risk_score >= risk_min)
    if risk_max is not None:
        stmt = stmt.where(Stock.risk_score <= risk_max)
    for column, bound, is_min in (
        (metric("roe_pct"), roe_min, True), (metric("debt_to_equity"), debt_to_equity_max, False),
        (metric("revenue_growth_pct"), revenue_growth_min, True), (metric("profit_margin_pct"), profit_margin_min, True),
        (metric("dividend_yield_pct"), dividend_yield_min, True), (metric("return_1y_pct"), return_1y_min, True),
        (metric("roce_pct"), roce_min, True), (metric("revenue_cagr_3y_pct"), revenue_cagr_3y_min, True),
        (metric("profit_cagr_3y_pct"), profit_cagr_3y_min, True), (Stock.promoter_pct, promoter_min, True),
        (metric("promoter_change_pp"), promoter_change_min, True), (Stock.rsi_14, rsi_min, True),
        (Stock.rsi_14, rsi_max, False), (Stock.sma50_gap_pct, sma50_gap_min, True),
        (Stock.sma50_gap_pct, sma50_gap_max, False), (Stock.sma200_gap_pct, sma200_gap_min, True),
        (Stock.sma200_gap_pct, sma200_gap_max, False), (Stock.from_high_52w_pct, from_high_min, True),
        (Stock.from_low_52w_pct, from_low_max, False),
        # 20-session average traded value; the filter is in crore (₹1 Cr = 1e7)
        (Stock.turnover_20d, turnover_min_cr * 1e7 if turnover_min_cr is not None else None, True),
        (Stock.market_cap, market_cap_min_cr * 1e7 if market_cap_min_cr is not None else None, True),
        (Stock.market_cap, market_cap_max_cr * 1e7 if market_cap_max_cr is not None else None, False),
    ):
        if bound is not None:
            stmt = stmt.where(column >= bound if is_min else column <= bound)

    sort_columns: dict[str, Any] = {
        "ticker": Stock.ticker, "market_cap": Stock.market_cap, "pe": metric("pe_ratio"), "roe": metric("roe_pct"),
        "revenue_growth": metric("revenue_growth_pct"), "profit_margin": metric("profit_margin_pct"),
        "dividend_yield": metric("dividend_yield_pct"), "return_1y": metric("return_1y_pct"), "risk": Stock.risk_score,
        "roce": metric("roce_pct"), "revenue_cagr_3y": metric("revenue_cagr_3y_pct"), "profit_cagr_3y": metric("profit_cagr_3y_pct"),
        "promoter": Stock.promoter_pct, "promoter_change": metric("promoter_change_pp"),
        "rsi": Stock.rsi_14, "turnover": Stock.turnover_1d, "from_high": Stock.from_high_52w_pct,
        "strength": strength_q.c.strength,
    }
    if formula:
        try:
            stmt = stmt.where(parse_formula(formula, formula_fields(metric)))
        except ValueError as e:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(e)) from e
    if sector:
        stmt = stmt.where(Stock.sector == sector)
    if industry:  # NSE's industry groups, the ones peers use
        stmt = stmt.where(Stock.industry == industry)
    # Traded value and market cap are in the listing currency, so rupee filters and rankings cover Indian listings only
    if turnover_min_cr is not None or market_cap_min_cr is not None or market_cap_max_cr is not None \
            or (sort or "").lstrip("-") == "turnover":
        stmt = stmt.where(or_(Stock.ticker.ilike("%.NS"), Stock.ticker.ilike("%.BO")))
    data_filters = (pe_min, pe_max, beta_min, beta_max, risk_min, risk_max, signals, roe_min, debt_to_equity_max,
                    revenue_growth_min, profit_margin_min, dividend_yield_min, return_1y_min, strength_min, roce_min,
                    revenue_cagr_3y_min, profit_cagr_3y_min, promoter_min, promoter_change_min, rsi_min, rsi_max,
                    sma50_gap_min, sma50_gap_max, sma200_gap_min, sma200_gap_max, from_high_min, from_low_max,
                    turnover_min_cr, market_cap_min_cr, market_cap_max_cr, sector, industry, formula)
    ranked = any(f is not None for f in data_filters) or (sort or "ticker").lstrip("-") != "ticker"
    if ranked:
        now = utcnow()
        other_cutoff = quote_cutoffs(now)[1]
        india_cutoff = last_close_cutoff(now)  # rows older than a live quote still carry price_stale
        indian = or_(Stock.ticker.like("%.NS"), Stock.ticker.like("%.BO"))
        cutoff = case((indian, india_cutoff), else_=other_cutoff)
        stmt = stmt.where(Stock.price > 0, Stock.price_updated_at.between(cutoff, now))
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    order: Any = Stock.ticker
    if sort:
        column = sort_columns[sort.lstrip("-")]
        order = (column.desc() if sort.startswith("-") else column.asc()).nulls_last()
    result = await db.execute(stmt.order_by(order, Stock.ticker).limit(limit).offset(offset))
    db_stocks = result.scalars().all()

    response_items = [to_search_item(stock) for stock in db_stocks]
    if nse := [i.ticker for i in response_items if i.ticker.endswith(".NS")]:
        scores = dict((await db.execute(select(strength_q.c.ticker, strength_q.c.strength)
                                        .where(strength_q.c.ticker.in_(nse)))).tuples().all())
        for item in response_items:
            item.strength = int(scores[item.ticker]) if scores.get(item.ticker) is not None else None

    if not ranked:
        q = (query or "").strip().upper()
        listed = directory  # market-filtered, tracked stocks included: for the misspelling fallback below
        directory = directory.where(~ListedSecurity.ticker.in_(select(Stock.ticker)))
        if q:
            directory = directory.where(
                or_(ListedSecurity.ticker.ilike(f"%{q}%"), ListedSecurity.name.ilike(f"%{q}%"))
            )
        dir_total = (await db.execute(select(func.count()).select_from(directory.subquery()))).scalar_one()
        room = limit - len(response_items)
        if room > 0:
            # Exact symbol (TCS.NS / TCS.BO / TCS) first, then symbol prefix, then name matches
            import re

            from app.services.stock_lookup import EXCHANGE_PREFERENCE

            # Exact symbol, symbol prefix, name prefix, whole-word name match, then any substring
            # ("ITC" inside "Fitch" last); ties go to NSE, BSE, then US
            rank = case(
                (or_(ListedSecurity.ticker == q, ListedSecurity.ticker.ilike(f"{q}.%")), 0),
                (ListedSecurity.ticker.ilike(f"{q}%"), 1),
                (ListedSecurity.name.ilike(f"{q}%"), 2),
                (ListedSecurity.name.op("~*")(rf"\m{re.escape(q)}"), 3),
                else_=4,
            )
            hits = await db.execute(
                directory.order_by(rank, EXCHANGE_PREFERENCE, func.length(ListedSecurity.ticker), ListedSecurity.ticker)
                .limit(room)
                .offset(max(0, offset - total))
            )
            response_items += [_directory_item(d) for d in hits.scalars()]
        total += dir_total

        if q and total == 0 and offset == 0:
            # Nothing contains the text, so it's probably misspelt: offer the closest company names
            from app.services.stock_lookup import EXCHANGE_PREFERENCE, close_name_matches

            pairs = (await db.execute(
                listed.with_only_columns(ListedSecurity.ticker, ListedSecurity.name).order_by(EXCHANGE_PREFERENCE)
            )).all()
            tickers = close_name_matches(q, [(t, n) for t, n in pairs], limit)
            tracked = {s.ticker: s for s in (await db.execute(select(Stock).where(Stock.ticker.in_(tickers)))).scalars()}
            listings = {d.ticker: d for d in (await db.execute(select(ListedSecurity).where(ListedSecurity.ticker.in_(tickers)))).scalars()}
            response_items = [to_search_item(tracked[t]) if t in tracked else _directory_item(listings[t]) for t in tickers]
            total = len(response_items)

    return StockSearchListResponse(stocks=response_items, total_count=int(total))


class StockGroup(BaseModel):
    name: str
    count: int


class StockGroups(BaseModel):
    sectors: list[StockGroup]
    industries: list[StockGroup] = Field(description="NSE's industry groups, Indian stocks only")


@router.get("/stocks/groups", response_model=StockGroups)
async def list_stock_groups(current_user: CurrentUser, db: DBSession) -> StockGroups:
    """Sectors and NSE industries of tracked stocks, with how many each holds, for the screener's picker."""
    from sqlalchemy import func, select

    from app.models.stock import Stock

    async def groups(column: Any) -> list[StockGroup]:
        rows = await db.execute(select(column, func.count()).where(column.is_not(None), column != "")
                                .group_by(column).order_by(column))
        return [StockGroup(name=n, count=c) for n, c in rows.tuples()]

    return StockGroups(sectors=await groups(Stock.sector), industries=await groups(Stock.industry))


class ResolvedTicker(BaseModel):
    ticker: str
    name: str | None = None
    exchange: str | None = None


@router.get("/stocks/resolve", response_model=ResolvedTicker)
async def resolve_stock(q: str, current_user: CurrentUser, db: DBSession, exact: bool = False) -> ResolvedTicker:
    """The listed ticker meant by a typed symbol or name ("ITC" -> ITC.NS, "infosys" -> INFY.NS).
    `exact=true` matches tickers and ISINs only, never a company name (for tickers in URLs)."""
    from app.models.listed_security import ListedSecurity
    from app.services.stock_lookup import resolve_ticker

    ticker = await resolve_ticker(db, q, by_name=not exact)
    if ticker is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"No listed security matches {q!r}")
    listed = await db.get(ListedSecurity, ticker)
    return ResolvedTicker(ticker=ticker, name=listed.name if listed else None, exchange=listed.exchange if listed else None)


@router.get("/stocks/{ticker}/research", response_model=ResearchReportResponse)
async def get_stock_research(
    ticker: str,
    current_user: CurrentUser,
    db: DBSession,
    redis: RedisClient,
    refresh: bool = False,
) -> ResearchReportResponse:
    """
    Get research report for a stock.

    Args:
        ticker: Stock ticker symbol
        current_user: Authenticated user
        db: Database session
        refresh: Regenerate even if the cached report is still fresh

    Returns:
        Research report
    """
    from sqlalchemy import select

    from app.models.research import ResearchReport
    from app.services.stock_lookup import resolve_ticker

    ticker_upper = ticker.upper()
    # A name no exchange lists (e.g. before its IPO) has no data, so a report would be made up.
    if await resolve_ticker(db, ticker_upper) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{ticker_upper} isn't listed on any exchange yet")

    # Check cache / database first
    stmt = select(ResearchReport).where(ResearchReport.ticker == ticker_upper)
    result = await db.execute(stmt)
    report = result.scalar_one_or_none()

    max_age = timedelta(hours=settings.research_cache_max_age_hours)
    if (
        not refresh
        and report
        and report.structured_json
        and "outlook_score" in report.structured_json  # older reports regenerate to get one
        and utcnow() - report.updated_at < max_age
    ):
        return ResearchReportResponse(**{**report.structured_json, "generated_at": report.updated_at})

    # Each generation is a paid LLM call, so cap it per user.
    await enforce_rate_limit(
        redis,
        f"research:{current_user['id']}",
        settings.research_generation_limit_per_hour,
        3600,
    )
    report_data = await research_engine.generate_research_report(
        db,
        ticker_upper,
        openai_api_key=current_user["openai_api_key"],
        sec_user_agent=current_user["sec_user_agent"],
    )

    if not report_data and report and report.structured_json:
        # Refresh failed: a stale report beats an error.
        return ResearchReportResponse(**{**report.structured_json, "generated_at": report.updated_at})
    if not report_data:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to generate research report for {ticker}",
        )

    return ResearchReportResponse(**{**report_data, "generated_at": utcnow()})


class FilingRequest(BaseModel):
    """Link to an earnings filing PDF (call transcript, results or investor presentation)."""

    url: str = Field(..., max_length=1000)


class FilingResponse(BaseModel):
    """The filing currently used as research context for a stock."""

    url: str | None
    updated_at: datetime | None
    chars: int


def _filing_response(stock: Any) -> FilingResponse:
    return FilingResponse(
        url=stock.filing_url if stock else None,
        updated_at=stock.filing_updated_at if stock else None,
        chars=len(stock.filing_text or "") if stock else 0,
    )


@router.get("/stocks/{ticker}/filing", response_model=FilingResponse)
async def get_stock_filing(ticker: str, current_user: CurrentUser, db: DBSession) -> FilingResponse:
    """The linked earnings filing for a stock, if any."""
    from sqlalchemy import select

    from app.models.stock import Stock

    stock = (
        await db.execute(select(Stock).where(Stock.ticker == ticker.upper()))
    ).scalar_one_or_none()
    return _filing_response(stock)


@router.put("/stocks/{ticker}/filing", response_model=FilingResponse)
async def set_stock_filing(
    ticker: str,
    request: FilingRequest,
    current_user: CurrentUser,
) -> FilingResponse:
    """Shared evidence is maintained by the server, never by a signed-in reader."""
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Shared filings are maintained by the server")


@router.delete("/stocks/{ticker}/filing", status_code=status.HTTP_204_NO_CONTENT)
async def clear_stock_filing(ticker: str, current_user: CurrentUser) -> None:
    """Reject edits to shared evidence before any database or network writes."""
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Shared filings are maintained by the server")


class PricePoint(BaseModel):
    """One close in a price history series."""

    date: str
    close: float
    open: float | None = None  # with high/low/volume: for the candlestick view; null when Yahoo leaves a gap
    high: float | None = None
    low: float | None = None
    volume: float | None = None


def _num(v: object) -> float | None:
    f = float(v)  # type: ignore[arg-type]
    return None if f != f else round(f, 4)  # NaN -> None


class PriceHistoryResponse(BaseModel):
    """Closing prices for a ticker over a range."""

    ticker: str
    range: str
    points: list[PricePoint]
    change_pct: float


# range -> (yfinance period, interval); weekly bars keep 5Y responses small
_HISTORY_RANGES: dict[str, tuple[str, str]] = {
    "1D": ("1d", "5m"),  # the latest session; Yahoo keeps 5-minute bars for 60 days
    "5D": ("5d", "15m"),
    "1M": ("1mo", "1d"),
    "6M": ("6mo", "1d"),
    "1Y": ("1y", "1d"),
    "5Y": ("5y", "1wk"),
}
_HISTORY_TTL_SECONDS = 15 * 60
_INTRADAY_TTL_SECONDS = 2 * 60
INTRADAY = {"1D", "5D"}
_history_cache: dict[tuple[str, str], tuple[float, list[PricePoint]]] = {}


def _download_history(ticker: str, range_: str) -> list[PricePoint]:
    import yfinance as yf

    period, interval = _HISTORY_RANGES[range_]
    frame = yf.Ticker(ticker).history(period=period, interval=interval)
    if "Close" not in frame:
        return []
    frame = frame.dropna(subset=["Close"])
    col = {k: frame[k] if k in frame else None for k in ("Open", "High", "Low", "Volume")}
    fmt = "%Y-%m-%dT%H:%M" if range_ in INTRADAY else "%Y-%m-%d"  # intraday: the exchange's local time
    return [
        PricePoint(
            date=ts.strftime(fmt), close=round(float(close), 4),
            **{k.lower(): _num(c[ts]) if c is not None else None for k, c in col.items()},
        )
        for ts, close in frame["Close"].items()
    ]


class TechnicalsResponse(BaseModel):
    """Latest technical indicators from one year of daily closes."""

    ticker: str
    price: float
    rsi_14: float | None
    sma_20: float | None
    sma_50: float | None
    sma_200: float | None
    macd: float | None
    macd_signal: float | None
    high_1y: float
    low_1y: float
    pct_from_high: float | None
    notes: list[str]


class LiveQuote(BaseModel):
    ticker: str
    name: str | None = None
    price: float | None = None
    previous_close: float | None = None
    change_pct: float | None = None
    as_of: datetime | None = Field(None, description="when the price is from (UTC)")
    minutes_old: int | None = Field(None, description="over ~15: market closed or delayed, the last traded price")
    quote: str | None = Field(None, description='"live at 11:42 IST" or "last traded at 15:29 IST on 02 Dec"')
    live: bool = Field(..., description="false: no fresh quote right now, this is the last stored price")


QUOTES_PER_HOUR = 600  # the stock page asks every 15 s while the market is open


@router.get("/stocks/{ticker}/quote", response_model=LiveQuote)
async def get_live_quote(ticker: str, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> LiveQuote:
    """The price right now (Yahoo's latest one-minute bar) and today's move; also updates the stored price."""
    from app.services.live_quote import live_quote

    await enforce_rate_limit(redis, f"quote:{current_user['id']}", QUOTES_PER_HOUR, 3600)
    quote = await live_quote(db, ticker)
    if "error" in quote:
        raise HTTPException(status.HTTP_404_NOT_FOUND, quote["error"])
    return LiveQuote(**quote)


# Names a screener formula can use, with what each means; rupee amounts are in crore
FORMULA_FIELDS: dict[str, str] = {
    "pe": "price / earnings", "roe": "return on equity %", "roce": "return on capital employed %",
    "debt_to_equity": "debt / equity", "revenue_growth": "revenue growth % (latest year)",
    "revenue_cagr_3y": "revenue growth % a year over 3 years", "profit_cagr_3y": "profit growth % a year over 3 years",
    "profit_margin": "net profit margin %", "dividend_yield": "dividend yield %", "return_1y": "1-year price return %",
    "promoter": "promoter holding %", "promoter_change": "promoter holding change, points", "beta": "beta",
    "risk": "Quantara risk score, 0-100", "rsi": "14-day RSI", "sma50_gap": "% above the 50-day average",
    "sma200_gap": "% above the 200-day average", "from_high": "% from the 52-week high (0 or less)",
    "from_low": "% above the 52-week low", "market_cap_cr": "market cap, ₹ crore (Indian listings)",
    "turnover_cr": "average daily traded value over 20 sessions, ₹ crore",
}


def formula_fields(metric: Any) -> dict[str, Any]:
    from app.models.stock import Stock

    columns = {
        "pe": metric("pe_ratio"), "roe": metric("roe_pct"), "roce": metric("roce_pct"),
        "debt_to_equity": metric("debt_to_equity"), "revenue_growth": metric("revenue_growth_pct"),
        "revenue_cagr_3y": metric("revenue_cagr_3y_pct"), "profit_cagr_3y": metric("profit_cagr_3y_pct"),
        "profit_margin": metric("profit_margin_pct"), "dividend_yield": metric("dividend_yield_pct"),
        "return_1y": metric("return_1y_pct"), "promoter": Stock.promoter_pct, "promoter_change": metric("promoter_change_pp"),
        "beta": Stock.beta, "risk": Stock.risk_score, "rsi": Stock.rsi_14, "sma50_gap": Stock.sma50_gap_pct,
        "sma200_gap": Stock.sma200_gap_pct, "from_high": Stock.from_high_52w_pct, "from_low": Stock.from_low_52w_pct,
        "market_cap_cr": Stock.market_cap / 1e7, "turnover_cr": Stock.turnover_20d / 1e7,
    }
    assert columns.keys() == FORMULA_FIELDS.keys()
    return columns


@router.get("/stocks/formula-fields")
async def get_formula_fields(current_user: CurrentUser) -> dict[str, str]:
    """The names a screener formula can use, each with what it means."""
    return FORMULA_FIELDS


TEXT_SORTS = {"market_cap", "pe", "roe", "roce", "revenue_growth", "revenue_cagr_3y", "profit_cagr_3y", "profit_margin",
              "dividend_yield", "return_1y", "promoter", "promoter_change", "risk", "rsi", "turnover", "from_high", "strength"}
TEXT_SCREENS_PER_HOUR = 30


class TextScreenRequest(BaseModel):
    text: str = Field(min_length=3, max_length=300)


class TextScreen(BaseModel):
    formula: str
    sort: str | None = None  # a /stocks/search sort, e.g. "-roe"
    explanation: str


@router.post("/stocks/screen-from-text", response_model=TextScreen)
async def screen_from_text(body: TextScreenRequest, current_user: CurrentUser, redis: RedisClient) -> TextScreen:
    """A screen described in words, turned into a formula by the AI and checked by the formula parser before
    it's returned: the AI only writes the formula, and the search runs it as usual."""
    from app.core.plans import require_feature
    from app.models.stock import Stock
    from app.services.screen_text import formula_from_text

    require_feature(current_user, "kosh")
    await enforce_rate_limit(redis, f"screen-text:{current_user['id']}", TEXT_SCREENS_PER_HOUR, 3600)
    out = await formula_from_text(body.text, FORMULA_FIELDS, sorted(TEXT_SORTS), current_user.get("openai_api_key"))
    if out is None:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "The AI couldn't turn that into a screen just now. Try again.")
    try:
        parse_formula(out["formula"], formula_fields(lambda key: getattr(Stock, key)))
    except ValueError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            f"Couldn't make a screen from that ({e}). Try naming the numbers, e.g. ROE above 15.") from e
    sort = out["sort"] if out["sort"] and out["sort"].lstrip("-") in TEXT_SORTS else None
    return TextScreen(formula=out["formula"], sort=sort, explanation=out["explanation"])


@router.get("/stocks/{ticker}/history", response_model=PriceHistoryResponse)
async def get_price_history(
    ticker: str,
    current_user: CurrentUser,
    range: Annotated[Literal["1D", "5D", "1M", "6M", "1Y", "5Y"], Query()] = "1Y",
) -> PriceHistoryResponse:
    """Price history for charts: 5- or 15-minute bars for 1D/5D (cached 2 minutes), daily or weekly otherwise (15)."""
    import asyncio
    import time

    key = (ticker.upper(), range)
    cached = _history_cache.get(key)
    if cached and time.monotonic() - cached[0] < (_INTRADAY_TTL_SECONDS if range in INTRADAY else _HISTORY_TTL_SECONDS):
        points = cached[1]
    else:
        try:
            points = await asyncio.to_thread(_download_history, key[0], range)
        except Exception:
            points = []
        if points:  # don't cache failures
            _history_cache[key] = (time.monotonic(), points)

    if not points:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No price history found for {key[0]}",
        )
    start = points[0].open if range in INTRADAY and points[0].open else points[0].close  # intraday: from the first bar's open
    change = (points[-1].close / start - 1) * 100 if start else 0.0
    return PriceHistoryResponse(
        ticker=key[0], range=range, points=points, change_pct=round(change, 2)
    )


@router.get("/stocks/{ticker}/technicals", response_model=TechnicalsResponse)
async def get_technicals(ticker: str, current_user: CurrentUser) -> TechnicalsResponse:
    """RSI, moving averages and MACD, from the cached 1-year price history."""
    from app.services.technicals import indicators

    history = await get_price_history(ticker, current_user, "1Y")
    values = indicators([p.close for p in history.points])
    if values is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Not enough price history for {history.ticker}",
        )
    return TechnicalsResponse(ticker=history.ticker, **values)


class ValuationPoint(BaseModel):
    date: str
    pe: float | None = Field(None, description="null: no recent filing, or a loss")
    eps: float | None = Field(None, description="EPS behind this P/E: last audited year or last four quarters")
    pb: float | None = Field(None, description="Price to book value per share; null: no recent balance sheet, or negative equity")
    stand_in: bool = Field(False, description="A quarter is missing on NSE: an older trailing year stands in")


class ValuationHistory(BaseModel):
    """P/E and P/B over time against their own medians, from NSE filings and split-adjusted closes."""

    ticker: str
    range: str
    points: list[ValuationPoint]
    median_pe: float | None
    median_pb: float | None = None
    weekly: bool
    note: str


_VALUATION_RANGES: dict[str, tuple[str, str]] = {"1Y": ("1y", "1d"), "3Y": ("3y", "1wk"), "5Y": ("5y", "1wk")}
_valuation_cache: dict[tuple[str, str], tuple[float, ValuationHistory]] = {}


@router.get("/stocks/{ticker}/valuation", response_model=ValuationHistory)
async def get_valuation_history(
    ticker: str,
    current_user: CurrentUser,
    db: DBSession,
    range: Annotated[Literal["1Y", "3Y", "5Y"], Query()] = "5Y",
) -> ValuationHistory:
    """P/E for each close (weekly past a year) and its median over the range: NSE stocks, 2019 on."""
    import time

    from sqlalchemy import select

    from app.models.quarterly_result import QuarterlyEps, QuarterlyResult
    from app.services import valuation
    from app.services.price_service import _yahoo

    key = (ticker.upper(), range)
    if not key[0].endswith(".NS"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "P/E history comes from NSE filings: NSE stocks only")
    cached = _valuation_cache.get(key)
    if cached and time.monotonic() - cached[0] < _HISTORY_TTL_SECONDS:
        return cached[1]

    quarters = list((await db.execute(select(QuarterlyResult).where(QuarterlyResult.ticker == key[0]))).scalars())
    consolidated = max(quarters, key=lambda q: q.quarter_end).consolidated if quarters else True
    try:
        await valuation.store_past_eps(db, key[0], consolidated)
    except Exception as e:  # NSE down: chart what is stored
        logger.warning(f"Past EPS refresh failed for {key[0]}: {e}")
        await db.rollback()
    past = (await db.execute(select(QuarterlyEps.quarter_end, QuarterlyEps.eps, QuarterlyEps.book, QuarterlyEps.shares).where(
        QuarterlyEps.ticker == key[0], QuarterlyEps.consolidated == consolidated))).tuples().all()
    current = [q for q in quarters if q.consolidated == consolidated]
    eps_by_quarter = {end: eps for end, eps, _, _ in past} | {q.quarter_end: q.eps for q in current}
    # Integrated filings carry no share count, so it comes from profit over EPS (a weighted average, close enough)
    books = [(end, book, shares) for end, _, book, shares in past] + [
        (q.quarter_end, q.owners_equity, q.owners_profit / q.eps if q.owners_profit and q.eps and abs(q.eps) >= 0.1 else None)
        for q in current]
    try:
        closes, splits = await _yahoo(valuation.yahoo_closes, key[0], *_VALUATION_RANGES[range])
    except Exception:
        closes, splits = [], []
    steps = valuation.eps_steps(list(eps_by_quarter.items()))
    series = valuation.pe_series(closes, steps, splits)
    pb = {d: ratio for d, ratio, _ in valuation.pe_series(closes, valuation.book_steps(books), splits)}
    while series and series[0][1] is None and pb.get(series[0][0]) is None:  # before the first filing
        series.pop(0)
    if not any(pe is not None or pb.get(d) is not None for d, pe, _ in series):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No P/E or P/B history for {key[0]}: no filings with EPS or equity")
    bridges = [(a, b) for a, b in valuation.bridged(steps) if series and b > series[0][0]]
    result = ValuationHistory(
        ticker=key[0], range=range, weekly=range != "1Y",
        median_pe=valuation.median_pe([p for p in series if not valuation.stood_in(p[0], bridges)]),
        median_pb=valuation.median_pe([(d, pb.get(d), None) for d, _, _ in series]),
        points=[ValuationPoint(date=d.isoformat(), pe=pe, eps=eps, pb=pb.get(d), stand_in=valuation.stood_in(d, bridges))
                for d, pe, eps in series],
        note=f"EPS and book value from NSE {'consolidated' if consolidated else 'standalone'} filings (book value yearly"
        " before 2023, half-yearly since); prices from Yahoo, split-adjusted."
        + "".join(f" Dashed: NSE has no filing for the quarter after {a:%b %Y}, so the year to {a:%b %Y} stands in"
                  f" until {b:%b %Y}, left out of the median." for a, b in bridges),
    )
    _valuation_cache[key] = (time.monotonic(), result)
    return result


class ResultQuarter(BaseModel):
    quarter_end: str
    revenue: float | None = Field(description="Revenue from operations, rupees")
    profit: float | None = Field(description="Profit for the period, rupees (minority interest included)")
    margin_pct: float | None
    revenue_yoy_pct: float | None
    profit_yoy_pct: float | None


class ResultYear(BaseModel):
    year_end: str
    revenue: float | None = Field(description="Revenue from operations for the year, rupees")
    profit: float | None
    margin_pct: float | None
    revenue_yoy_pct: float | None
    profit_yoy_pct: float | None


class BalanceSheet(BaseModel):
    period_end: str
    assets: float | None = Field(description="Total assets, rupees")
    equity: float | None = Field(description="Shareholders' equity (the owners' share when filed)")
    borrowings: float | None
    cash: float | None
    debt_to_equity: float | None
    operating_cash_flow: float | None = Field(description="Cash from operations, year to date")
    capex: float | None = Field(description="Spent on property, plant and equipment, year to date")
    free_cash_flow: float | None
    cash_flow_months: Literal[6, 12] | None = Field(description="What the cash-flow figures cover: the half year or the year")


class ResultsHistory(BaseModel):
    ticker: str
    consolidated: bool
    quarters: list[ResultQuarter] = Field(description="Oldest first, all on the latest filing's basis")
    years: list[ResultYear] = Field(default=[], description="Audited years, oldest first, on the same basis")
    balance_sheets: list[BalanceSheet] = Field(default=[], description="Half-year and year ends, oldest first, same basis")


@router.get("/stocks/{ticker}/results", response_model=ResultsHistory)
async def get_results_history(ticker: str, current_user: CurrentUser, db: DBSession) -> ResultsHistory:
    """Quarterly sales, profit and net margin from NSE filings, each against the same quarter a year before."""
    from sqlalchemy import select

    from app.models.quarterly_result import AnnualResult, QuarterlyResult
    from app.services.earnings import growth

    rows = list((await db.execute(select(QuarterlyResult).where(QuarterlyResult.ticker == ticker.upper())
                                  .order_by(QuarterlyResult.quarter_end))).scalars())
    if not rows or not any(r.revenue is not None or r.profit is not None for r in rows):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No NSE results filed for {ticker.upper()}")
    basis = rows[-1].consolidated
    rows = [r for r in rows if r.consolidated == basis]  # a standalone quarter beside consolidated ones isn't comparable

    def year_ago(r: QuarterlyResult) -> QuarterlyResult | None:
        return next((o for o in rows if abs((r.quarter_end - o.quarter_end).days - 365) <= 10), None)

    quarters = []
    for r in rows:
        before = year_ago(r)
        quarters.append(ResultQuarter(
            quarter_end=r.quarter_end.isoformat(), revenue=r.revenue, profit=r.profit,
            margin_pct=round(r.profit / r.revenue * 100, 1) if r.profit is not None and r.revenue else None,
            revenue_yoy_pct=growth(r.revenue, before.revenue if before else None),
            profit_yoy_pct=growth(r.profit, before.profit if before else None),
        ))
    annual = list((await db.execute(select(AnnualResult).where(
        AnnualResult.ticker == ticker.upper(), AnnualResult.consolidated == basis, AnnualResult.revenue.is_not(None))
        .order_by(AnnualResult.year_end))).scalars())
    years = []
    for i, y in enumerate(annual):
        before = annual[i - 1] if i and abs((y.year_end - annual[i - 1].year_end).days - 365) <= 10 else None
        years.append(ResultYear(
            year_end=y.year_end.isoformat(), revenue=y.revenue, profit=y.profit,
            margin_pct=round(y.profit / y.revenue * 100, 1) if y.profit is not None and y.revenue else None,
            revenue_yoy_pct=growth(y.revenue, before.revenue if before else None),
            profit_yoy_pct=growth(y.profit, before.profit if before else None),
        ))
    year_ends = {y.year_end for y in annual}
    sheets = []
    for r in rows:
        if r.assets is None:
            continue  # a quarter without a balance sheet (Jun, Dec)
        equity = r.owners_equity if r.owners_equity is not None else r.equity
        ocf = r.operating_cash_flow
        sheets.append(BalanceSheet(
            period_end=r.quarter_end.isoformat(), assets=r.assets, equity=equity, borrowings=r.borrowings, cash=r.cash,
            debt_to_equity=round(r.borrowings / equity, 2) if r.borrowings is not None and equity and equity > 0 else None,
            operating_cash_flow=ocf, capex=r.capex,
            free_cash_flow=ocf - r.capex if ocf is not None and r.capex is not None else None,
            # A year-end quarter also stored the whole year (full_year_end); otherwise it is the half year
            cash_flow_months=None if ocf is None else 12 if r.quarter_end in year_ends else 6,
        ))
    return ResultsHistory(ticker=ticker.upper(), consolidated=basis, quarters=quarters, years=years, balance_sheets=sheets)


class CommentaryLine(BaseModel):
    title: str
    message: str
    mood: Literal["positive", "negative"]


class PeerRow(BaseModel):
    ticker: str
    name: str
    market_cap: float | None
    pe_ratio: float | None
    roe_pct: float | None
    revenue_cagr_3y_pct: float | None
    profit_margin_pct: float | None
    dividend_yield_pct: float | None


class PeerTable(BaseModel):
    group: str
    kind: Literal["industry", "sector"]
    rows: list[PeerRow] = Field(description="The stock first, then its largest peers by market cap")
    medians: dict[str, float] = Field(description="Over the whole group, not just the rows shown")
    total: int = Field(description="Companies in the group besides the stock")


PEERS_SHOWN = 8


@router.get("/stocks/{ticker}/peers", response_model=PeerTable)
async def get_peers(ticker: str, current_user: CurrentUser, db: DBSession) -> PeerTable:
    """The stock beside the largest companies in its industry (or sector), same figures as What stands out."""
    from app.models.stock import Stock
    from app.services.commentary import medians, peer_stocks

    stock = await db.get(Stock, ticker.upper())
    group = await peer_stocks(db, stock) if stock else None
    if stock is None or group is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No peer group for {ticker.upper()}")
    name, kind, peers = group
    largest = sorted(peers, key=lambda p: p.market_cap or 0, reverse=True)[:PEERS_SHOWN]
    rows = [PeerRow(ticker=s.ticker, name=s.name or s.ticker, **{f: getattr(s, f) for f in PeerRow.model_fields
                                                                 if f not in ("ticker", "name")}) for s in (stock, *largest)]
    return PeerTable(group=name, kind=kind, rows=rows, medians=medians(peers), total=len(peers))


@router.get("/stocks/{ticker}/commentary", response_model=list[CommentaryLine])
async def get_commentary(ticker: str, current_user: CurrentUser, db: DBSession) -> list[CommentaryLine]:
    """What stands out: the stock's growth, returns, debt, valuation and promoter moves against its peers' medians."""
    from app.models.stock import Stock
    from app.services.commentary import commentary, peer_medians

    stock = await db.get(Stock, ticker.upper())
    if stock is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{ticker.upper()} is not tracked")
    return [CommentaryLine(**vars(line)) for line in commentary(stock, await peer_medians(db, stock))]


class ShareholdingQuarter(BaseModel):
    quarter: str
    promoter_pct: float
    fii_pct: float | None
    dii_pct: float | None
    mf_pct: float | None
    retail_pct: float | None
    shareholders: int | None


@router.get("/stocks/{ticker}/shareholding", response_model=list[ShareholdingQuarter])
async def get_shareholding(ticker: str, current_user: CurrentUser, db: DBSession) -> list[ShareholdingQuarter]:
    """Promoter, FII, DII, mutual fund and retail holding for the last 8 quarters, newest first (NSE stocks)."""
    from app.services.shareholding import shareholding_pattern

    ticker = ticker.upper()
    if not ticker.endswith(".NS") or not re.fullmatch(r"[A-Z0-9&-]{1,20}\.NS", ticker):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shareholding is available for NSE stocks")
    rows = await shareholding_pattern(db, ticker)
    return [
        ShareholdingQuarter(quarter=r.quarter.isoformat(), promoter_pct=r.promoter_pct, fii_pct=r.fii_pct, dii_pct=r.dii_pct,
                            mf_pct=r.mf_pct, retail_pct=r.retail_pct, shareholders=r.shareholders)
        for r in rows
    ]
