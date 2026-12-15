"""Fund track records: 1/3/5-year returns from each fund's NAV history (mfapi.in, free, no key), and the peers
that are fair to compare a fund with.

Every live growth fund is covered (about 3,600), held funds and their peers first, rechecked weekly.
"""

import asyncio
import re
import statistics
from collections.abc import Iterable, Sequence
from datetime import date, datetime, timedelta
from math import isclose, isfinite

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.logging import get_logger
from app.models.mutual_fund import MutualFund
from app.models.portfolio import PortfolioFund

logger = get_logger(__name__)

MFAPI = "https://api.mfapi.in/mf/{}"
CHECK_EVERY = timedelta(days=7)
STALE_RETRY = timedelta(hours=6)
CURRENT_NAV_DAYS = 4  # accommodates weekends and ordinary publication gaps
PER_PASS = 100  # funds fetched per background pass, so the price loop isn't held up
PAUSE_SECONDS = 0.3
MIN_PEERS = 5  # fewer funds than this with a track record: no verdict
LIVE_NAV_DAYS = 10  # a fund without a NAV this recent has closed or merged
# The peer group to suggest from when you hold no fund in a class that keeps up with its peers
SUGGEST = {"equity": "flexi cap", "debt": "corporate bond", "cash": "liquid", "gold": "gold"}

_METAL = re.compile(r"\b(gold|silver)\b", re.I)
_NOT_METAL = re.compile(r"\b(mining|equity)\b", re.I)  # gold-mining shares are equity, not gold
_INDEX = re.compile(r"\b((?:nifty|sensex|bse)\b.*?)\s+(?:index|etf)\b", re.I)


def peer_group(name: str, category: str | None) -> str | None:
    """Funds fair to compare: the AMFI category without its scheme-type prefix ("Equity Scheme - " and "Equity
    Schemes - " alike), index funds by the index they track, gold and silver funds together."""
    if (metal := _METAL.search(name)) and not _NOT_METAL.search(name):
        return metal.group(1).lower()
    if not category:
        return None
    if "index" in category.lower():
        # shortcut: index funds named without the index ("... Index Fund") get no peers; fine for the big indices
        m = _INDEX.search(name)
        return f"{m.group(1).lower()} index" if m else None
    return re.sub(r"\s+funds?$", "", category.split(" - ", 1)[-1].strip().lower()) or None


def plan(name: str) -> str:
    return "direct" if re.search(r"\bdirect\b", name, re.I) else "regular"


def is_growth(name: str) -> bool:
    return bool(re.search(r"growth", name, re.I)) and not re.search(r"idcw|dividend|bonus", name, re.I)


def cagr(history: Sequence[tuple[date, float]], years: int) -> float | None:
    """Compound yearly return over `years` up to the latest NAV; None if the history doesn't reach back that far.
    `history` is oldest first."""
    if not history:
        return None
    end_day, end_nav = history[-1]
    start = end_day - timedelta(days=round(365.25 * years))
    before = [(d, nav) for d, nav in history if d <= start]
    if not before or (start - before[-1][0]).days > LIVE_NAV_DAYS or before[-1][1] <= 0:
        return None
    return round(float((end_nav / before[-1][1]) ** (1 / years) - 1) * 100, 2)


def parse_history(data: dict) -> list[tuple[date, float]]:
    out = []
    for row in data.get("data") or []:
        try:
            day, nav = datetime.strptime(row["date"], "%d-%m-%Y").date(), float(row["nav"])
            if isfinite(nav) and nav > 0:
                out.append((day, nav))
        except (KeyError, TypeError, ValueError):
            continue
    return sorted(out)


def current_return_history(fund: MutualFund, today: date | None = None) -> bool:
    today = today or date.today()
    as_of = fund.returns_as_of
    return bool(as_of and today - timedelta(days=CURRENT_NAV_DAYS) <= as_of <= fund.nav_date <= today
                and as_of == fund.nav_date)


def peer_median(fund: MutualFund, peers: Iterable[MutualFund]) -> tuple[int, float, int] | None:
    """(years, median return, peer count) for `fund`'s horizon (3 years, else 1) among its peers, or None."""
    years = 3 if fund.return_3y_pct is not None else 1 if fund.return_1y_pct is not None else None
    if years is None or not current_return_history(fund):
        return None
    values = [v for p in peers if current_return_history(p) and p.returns_as_of == fund.returns_as_of
              and (v := getattr(p, f"return_{years}y_pct")) is not None]
    return (years, statistics.median(values), len(values)) if len(values) >= MIN_PEERS else None


def by_group(funds: Iterable[MutualFund]) -> dict[tuple[str, str], list[MutualFund]]:
    """Live growth funds by (peer group, plan)."""
    out: dict[tuple[str, str], list[MutualFund]] = {}
    for f in funds:
        if is_growth(f.name) and (g := peer_group(f.name, f.category)):
            out.setdefault((g, plan(f.name)), []).append(f)
    return out


async def fetch_history(client: httpx.AsyncClient, scheme_code: int) -> list[tuple[date, float]]:
    response = await client.get(MFAPI.format(scheme_code))
    response.raise_for_status()
    return parse_history(response.json())


async def live_funds(db: AsyncSession, today: date | None = None) -> list[MutualFund]:
    today = today or date.today()
    cutoff = today - timedelta(days=LIVE_NAV_DAYS)
    return list((await db.scalars(select(MutualFund).where(MutualFund.nav_date.between(cutoff, today)))).all())


async def refresh_fund_returns(db: AsyncSession, now: datetime | None = None, limit: int = PER_PASS) -> int:
    """Fetch NAV history for live growth funds: held funds, then their peers and the suggestion groups, then the
    rest (the fund explorer), oldest check first; returns how many funds were updated."""
    now = now or utcnow()
    held_codes = set((await db.execute(select(PortfolioFund.scheme_code).distinct())).scalars().all())
    groups = by_group(await live_funds(db, now.date()))
    wanted = {key for key, funds in groups.items() if any(f.scheme_code in held_codes for f in funds)}
    wanted |= {(g, "direct") for g in SUGGEST.values()}
    due = [(key in wanted, f) for key, funds in groups.items() for f in funds
           if f.returns_checked_at is None or f.returns_checked_at < now - CHECK_EVERY
           or (f.returns_as_of != f.nav_date and f.returns_checked_at <= now - STALE_RETRY)]
    due.sort(key=lambda kf: (kf[1].scheme_code not in held_codes, not kf[0], kf[1].returns_checked_at or datetime.min))
    updated = 0
    async with httpx.AsyncClient(timeout=20) as client:
        for _, fund in due[:limit]:
            fund.returns_checked_at = now  # attempt time, not the date of the data
            try:
                history = await fetch_history(client, fund.scheme_code)
            except (httpx.HTTPError, ValueError) as e:
                logger.warning(f"No NAV history for fund {fund.scheme_code}: {e}")
                continue
            finally:
                await asyncio.sleep(PAUSE_SECONDS)
            # Only compare when both sources agree on the exact NAV and date of the same plan.
            # An incomplete or future-dated response can't overwrite a verified track record.
            if not history or history[-1][0] != fund.nav_date or not isclose(history[-1][1], fund.nav, rel_tol=1e-8):
                continue
            fund.return_1y_pct, fund.return_3y_pct, fund.return_5y_pct = (cagr(history, y) for y in (1, 3, 5))
            fund.returns_as_of = fund.nav_date
            updated += 1
    await db.commit()
    if updated:
        logger.info(f"Refreshed track records for {updated}/{len(due)} mutual funds")
    return updated
