"""Every live mutual fund: search, filter by peer group and plan, sort by track record."""

import statistics
from datetime import date
from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from app.core.dependencies import CurrentUser, DBSession
from app.services.fund_returns import by_group, fund_rank_date, live_funds, plan, verified_returns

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
