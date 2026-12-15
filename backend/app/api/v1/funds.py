"""Every live mutual fund: search, filter by peer group and plan, sort by track record."""

from collections import defaultdict
from datetime import date
from statistics import median
from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from app.core.dependencies import CurrentUser, DBSession
from app.services.fund_returns import MIN_PEERS, by_group, current_return_history, live_funds, plan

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
    returns_as_of: str | None = None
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
    group: str | None = Query(None, max_length=100),
    plan_: Literal["direct", "regular", "all"] = Query("direct", alias="plan"),
    sort: SortKey = "return_3y",
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> FundExplorer:
    """Live growth funds (IDCW options left out: same portfolio, different payout), best track record first."""
    # shortcut: groups every live fund (~14,500 rows) per request; cache it if the page gets slow
    groups = by_group(await live_funds(db))
    samples: dict[tuple[str, str, date], list[float]] = defaultdict(list)
    for (g, p), funds in groups.items():
        for fund in funds:
            if current_return_history(fund) and fund.returns_as_of and fund.return_3y_pct is not None:
                samples[g, p, fund.returns_as_of].append(fund.return_3y_pct)
    medians = {key: median(values) for key, values in samples.items() if len(values) >= MIN_PEERS}
    words = q.lower().split()
    rows: list[FundRow] = []
    counts: dict[str, int] = {}
    for (g, p), funds in groups.items():
        if plan_ != "all" and p != plan_:
            continue
        for f in funds:
            if words and not all(w in f.name.lower() for w in words):
                continue
            counts[g] = counts.get(g, 0) + 1
            if group and g != group:
                continue
            current = current_return_history(f)
            peer = medians.get((g, p, f.returns_as_of)) if current and f.returns_as_of else None
            rows.append(FundRow(
                scheme_code=f.scheme_code, name=f.name, category=f.category, group=g, plan=plan(f.name),
                nav=f.nav, nav_date=f.nav_date.isoformat(),
                day_change_pct=round((f.nav / f.prev_nav - 1) * 100, 2) if f.prev_nav else None,
                returns_as_of=f.returns_as_of.isoformat() if current and f.returns_as_of else None,
                return_1y_pct=f.return_1y_pct if current else None,
                return_3y_pct=f.return_3y_pct if current else None,
                return_5y_pct=f.return_5y_pct if current else None,
                vs_peers_3y=round(f.return_3y_pct - peer, 2) if f.return_3y_pct is not None and peer is not None else None,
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
