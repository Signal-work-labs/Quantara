"""Every live mutual fund: search, filter by peer group and plan, sort by track record."""

import json
import statistics
from datetime import date, timedelta
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import select

from app.core.clock import utcnow
from app.core.dependencies import CurrentUser, DBSession, RedisClient, enforce_rate_limit
from app.models.mutual_fund import FundHolding, MutualFund
from app.services import fund_holdings
from app.services.fund_returns import (
    by_group,
    fetch_history,
    fund_rank_date,
    is_growth,
    live_funds,
    peer_group,
    plan,
    verified_returns,
)

router = APIRouter()

SortKey = Literal["return_1y", "return_3y", "return_5y", "name"]


class FundRow(BaseModel):
    scheme_code: int
    name: str
    category: str | None
    group: str
    plan: str
    nav: float
    nav_date: str
    day_change_pct: float | None
    return_1y_pct: float | None
    return_3y_pct: float | None
    return_5y_pct: float | None
    vs_peers_3y: float | None  # points above (or below) the peer group's median 3-year return


class GroupCount(BaseModel):
    group: str
    count: int


class FundExplorer(BaseModel):
    total: int
    funds: list[FundRow]
    groups: list[GroupCount]
    with_returns: int  # how many of the matching funds have a track record yet


@router.get("", response_model=FundExplorer)
async def explore_funds(
    current_user: CurrentUser,
    db: DBSession,
    q: str = Query("", max_length=100),
    group: str | None = Query(None, max_length=2000),  # one peer group, or several joined by "|"
    plan_: Literal["direct", "regular", "all"] = Query("direct", alias="plan"),
    sort: SortKey = "return_3y",
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> FundExplorer:
    """Live growth funds (IDCW options left out: same portfolio, different payout), best track record first."""
    # shortcut: groups every live fund (~14,500 rows) per request; cache it if the page gets slow
    today = fund_rank_date()
    groups = by_group(await live_funds(db, today))
    by_date: dict[tuple[str, str, date], list[float]] = {}
    for (peer_key, fund_plan), funds in groups.items():
        for f in funds:
            if verified_returns(f, today) and f.return_3y_pct is not None:
                by_date.setdefault((peer_key, fund_plan, f.nav_date), []).append(f.return_3y_pct)
    medians = {key: statistics.median(values) for key, values in by_date.items() if len(values) >= 5}
    words = q.lower().split()
    wanted = set(group.split("|")) if group else None
    rows: list[FundRow] = []
    counts: dict[str, int] = {}
    for (g, p), funds in groups.items():
        if plan_ != "all" and p != plan_:
            continue
        for f in funds:
            if words and not all(w in f.name.lower() for w in words):
                continue
            counts[g] = counts.get(g, 0) + 1
            if wanted and g not in wanted:
                continue
            valid = verified_returns(f, today)
            median = medians.get((g, p, f.nav_date))
            rows.append(FundRow(
                scheme_code=f.scheme_code, name=f.name, category=f.category, group=g, plan=plan(f.name),
                nav=f.nav, nav_date=f.nav_date.isoformat(),
                day_change_pct=round((f.nav / f.prev_nav - 1) * 100, 2) if f.prev_nav else None,
                return_1y_pct=f.return_1y_pct if valid else None, return_3y_pct=f.return_3y_pct if valid else None,
                return_5y_pct=f.return_5y_pct if valid else None,
                vs_peers_3y=round(f.return_3y_pct - median, 2) if valid and f.return_3y_pct is not None and median is not None else None,
            ))
    if sort == "name":
        rows.sort(key=lambda r: r.name.lower())
    else:
        field = f"{sort}_pct"
        # funds without that record go last, alphabetically
        rows.sort(key=lambda r: (getattr(r, field) is None, -(getattr(r, field) or 0), r.name.lower()))
    return FundExplorer(
        total=len(rows),
        funds=rows[offset:offset + limit],
        groups=[GroupCount(group=g, count=n) for g, n in sorted(counts.items(), key=lambda kv: -kv[1])],
        with_returns=sum(r.return_1y_pct is not None or r.return_3y_pct is not None for r in rows),
    )


class NavPoint(BaseModel):
    date: str
    nav: float


class Holding(BaseModel):
    name: str
    ticker: str | None
    kind: str
    sector: str | None
    weight: float


class Slice(BaseModel):
    name: str
    weight: float


class FundDetail(BaseModel):
    fund: FundRow
    isin: str | None
    peers: int  # funds in the same peer group and plan with a track record
    peer_median_3y: float | None
    rank_3y: int | None  # 1 = best 3-year return among those peers
    history: list[NavPoint] | None  # up to five years of NAVs; None when the source is down


class FundHoldings(BaseModel):
    as_of: str | None
    holdings: list[Holding]  # every line, largest first
    sectors: list[Slice]  # equity only
    kinds: list[Slice]  # equity, debt, cash, gold, other


HISTORY_TTL = 12 * 3600
HOLDINGS_FETCHES_PER_HOUR = 20  # each one is a few requests to Groww


def _split(rows: list[tuple[str, float]]) -> list[Slice]:
    totals: dict[str, float] = {}
    for name, weight in rows:
        totals[name] = totals.get(name, 0) + weight
    return [Slice(name=k, weight=round(v, 2)) for k, v in sorted(totals.items(), key=lambda kv: -kv[1])]


@router.get("/{scheme_code}", response_model=FundDetail)
async def fund_detail(scheme_code: int, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> FundDetail:
    """One fund: its NAV over time, how it ranks among its peers, and what it holds."""
    fund = await db.get(MutualFund, scheme_code)
    if fund is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No fund with that scheme code")
    today = fund_rank_date()
    group = peer_group(fund.name, fund.category)
    fund_plan = plan(fund.name)
    peers = [f for f in await live_funds(db, today)
             if is_growth(f.name) and plan(f.name) == fund_plan and peer_group(f.name, f.category) == group
             and verified_returns(f, today) and f.return_3y_pct is not None and f.nav_date == fund.nav_date] if group else []
    median = statistics.median(f.return_3y_pct for f in peers if f.return_3y_pct is not None) if len(peers) >= 5 else None
    valid = verified_returns(fund, today)
    ranked = sorted(peers, key=lambda f: -(f.return_3y_pct or 0))
    rank = next((i + 1 for i, f in enumerate(ranked) if f.scheme_code == scheme_code), None)

    key = f"fund-history:v1:{scheme_code}"
    history: list[NavPoint] | None
    if cached := await redis.get(key):
        history = [NavPoint(**p) for p in json.loads(cached)]
    else:
        try:
            async with httpx.AsyncClient(timeout=15) as client:
                points = await fetch_history(client, scheme_code)
            start = (points[-1][0] if points else today) - timedelta(days=5 * 365 + 2)
            history = [NavPoint(date=d.isoformat(), nav=v) for d, v in points if d >= start]
            await redis.set(key, json.dumps([h.model_dump() for h in history]), ex=HISTORY_TTL)
        except (httpx.HTTPError, ValueError, KeyError):
            history = None  # mfapi.in down or changed: show the rest of the page

    return FundDetail(
        fund=FundRow(
            scheme_code=fund.scheme_code, name=fund.name, category=fund.category, group=group or "other", plan=fund_plan,
            nav=fund.nav, nav_date=fund.nav_date.isoformat(),
            day_change_pct=round((fund.nav / fund.prev_nav - 1) * 100, 2) if fund.prev_nav else None,
            return_1y_pct=fund.return_1y_pct if valid else None, return_3y_pct=fund.return_3y_pct if valid else None,
            return_5y_pct=fund.return_5y_pct if valid else None,
            vs_peers_3y=round(fund.return_3y_pct - median, 2) if valid and fund.return_3y_pct is not None and median is not None else None,
        ),
        isin=fund.isin, peers=len(peers), peer_median_3y=round(median, 2) if median is not None else None,
        rank_3y=rank if median is not None else None, history=history,
    )


@router.get("/{scheme_code}/holdings", response_model=FundHoldings)
async def fund_holdings_detail(scheme_code: int, current_user: CurrentUser, db: DBSession, redis: RedisClient) -> FundHoldings:
    """What the fund owns, from its latest monthly portfolio. Fetched from Groww the first time anyone opens the fund,
    then again after a week, so funds nobody holds have holdings too."""
    fund = await db.get(MutualFund, scheme_code)
    if fund is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No fund with that scheme code")
    now = utcnow()
    if fund_holdings.holdings_due(fund, now):
        try:
            await enforce_rate_limit(redis, f"fund-holdings:{current_user['id']}", HOLDINGS_FETCHES_PER_HOUR, 3600)
        except HTTPException:
            pass  # over the limit: show what we have rather than an error
        else:
            index = await fund_holdings.ticker_index(db)
            async with httpx.AsyncClient(timeout=15, headers=fund_holdings.HEADERS) as client:
                await fund_holdings.refresh_one(db, client, fund, index, now)
            await db.commit()
    lines = (await db.execute(select(FundHolding).where(FundHolding.scheme_code == scheme_code)
                              .order_by(FundHolding.weight.desc()))).scalars().all()
    return FundHoldings(
        as_of=fund.holdings_as_of.isoformat() if fund.holdings_as_of else None,
        holdings=[Holding(name=h.name, ticker=h.ticker, kind=h.kind, sector=h.sector, weight=h.weight) for h in lines],
        sectors=_split([(h.sector or "Other", h.weight) for h in lines if h.kind == "equity"]),
        kinds=_split([(h.kind, h.weight) for h in lines]),
    )
