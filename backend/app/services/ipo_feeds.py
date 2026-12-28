"""IPOs when NSE's IPO API refuses the server (it blocks cloud servers).

- Upcoming: red herring prospectuses filed with SEBI. A company files its RHP just before the issue opens, and
  SEBI's public list is open to servers. It gives the company, the filing date and the document, not the price
  band, bid dates or subscription, which only NSE's IPO pages carry.
- New listings: NSE's equity list on its open archive host has each company's date of listing. It doesn't say how a
  company came to list, so IPOs sit alongside direct listings and demergers; they're labelled "New listing", not IPO.
"""

import asyncio
import csv
import html
import io
import json
import re
import time
from datetime import date, datetime, timedelta
from typing import Any

import httpx

from app.core.logging import get_logger

logger = get_logger(__name__)

SEBI_RHPS = "https://www.sebi.gov.in/sebiweb/home/HomeAction.do?doListing=yes&sid=3&ssid=15&smid=11"
NSE_EQUITY_LIST = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
TTL = 6 * 3600.0
RHP_DAYS = 30
LISTED_DAYS = 45
_HEADERS = {"User-Agent": "Quantara/1.0 (personal research app)"}
_cache: dict[str, tuple[float, str]] = {}

_ROW = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S)
FILING_ID = re.compile(r"_(\d{3,9})\.html$")


async def _text(client: httpx.AsyncClient, url: str) -> str | None:
    hit = _cache.get(url)
    if hit and time.monotonic() - hit[0] < TTL:
        return hit[1]
    try:
        resp = await client.get(url)
        resp.raise_for_status()
    except httpx.HTTPError as e:
        logger.warning(f"IPO source unavailable ({url}): {e}")
        return hit[1] if hit else None
    _cache[url] = (time.monotonic(), resp.text)
    return resp.text


def parse_sebi_rhps(page: str, today: date) -> list[dict]:
    """RHPs SEBI listed in the last RHP_DAYS, newest first."""
    out = []
    for row in _ROW.findall(page):
        when = re.search(r"<td>\s*([A-Z][a-z]{2} \d{2}, \d{4})\s*</td>", row)
        link = re.search(r'<a href="(https://www\.sebi\.gov\.in/filings/public-issues/[^"]+)"[^>]*title="([^"]+)"', row)
        if not when or not link:
            continue
        filed = datetime.strptime(when.group(1), "%b %d, %Y").date()
        if filed < today - timedelta(days=RHP_DAYS):
            continue
        name = html.unescape(link.group(2).split("<br")[0])
        if re.search(r"\b(?:Addendum|Corrigendum)\b", name, re.I):
            continue  # a correction to an RHP already listed, not an issue of its own
        filing = FILING_ID.search(link.group(1))
        name = re.sub(r"\s*[–-]\s*(?:RHP|Red Herring Prospectus|Prospectus)\s*$", "", name, flags=re.I).strip()
        name = name.title() if name.isupper() else name  # some filings are in capitals
        out.append({
            "symbol": None, "company": name, "status": f"Prospectus filed {filed:%d %b}", "start_date": None,
            "end_date": None, "listing_date": None, "price": None, "segment": "Main board", "subscribed_times": None,
            "document_url": link.group(1), "analysable": False, "filing_id": filing.group(1) if filing else None,
        })
    return out


def parse_recent_listings(text: str, today: date, days: int = LISTED_DAYS) -> list[dict]:
    """Companies NSE listed in the last `days`, newest first."""
    out = []
    for r in csv.DictReader(io.StringIO(text)):
        r = {k.strip(): (v or "").strip() for k, v in r.items() if k}
        try:
            listed = datetime.strptime(r.get("DATE OF LISTING", ""), "%d-%b-%Y").date()
        except ValueError:
            continue
        if listed < today - timedelta(days=days) or listed > today:
            continue
        if re.search(r"-RE\d*$", r.get("SYMBOL", "")):  # rights entitlements list too, but aren't IPOs
            continue
        out.append({
            "symbol": r.get("SYMBOL"), "company": r.get("NAME OF COMPANY"), "status": "New listing", "start_date": None,
            "end_date": None, "listing_date": listed.isoformat(), "price": None, "segment": r.get("SERIES") or None,
            "subscribed_times": None, "document_url": None, "analysable": False,
        })
    return sorted(out, key=lambda o: o["listing_date"], reverse=True)


def _key(name: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", re.sub(r"\blimited\b|\bltd\b", "", (name or "").lower()))


async def ipos(today: date) -> list[dict] | None:
    """Upcoming (RHP filed, not yet listed) then recently listed; None when both sources are down."""
    async with httpx.AsyncClient(headers=_HEADERS, timeout=30, follow_redirects=True) as client:
        page, listing = await _text(client, SEBI_RHPS), await _text(client, NSE_EQUITY_LIST)
    if page is None and listing is None:
        return None
    listed: list[dict[str, Any]] = parse_recent_listings(listing, today) if listing else []
    rhps = parse_sebi_rhps(page, today) if page else []
    filed = {_key(o["company"]): o["filing_id"] for o in rhps}
    for o in listed:  # a new listing keeps a link to its prospectus while SEBI still lists it
        o["filing_id"] = filed.get(_key(o["company"]))
    done = {_key(o["company"]) for o in listed}
    return [o for o in rhps if _key(o["company"]) not in done] + listed


async def sebi_filing(filing_id: str, today: date) -> dict | None:
    """One RHP from SEBI's own list (never a URL from a request), with the NSE listing it became, if any."""
    async with httpx.AsyncClient(headers=_HEADERS, timeout=30, follow_redirects=True) as client:
        page, listing = await _text(client, SEBI_RHPS), await _text(client, NSE_EQUITY_LIST)
    found = next((o for o in parse_sebi_rhps(page or "", today) if o["filing_id"] == filing_id), None)
    if found is None:
        return None
    listed = next((o for o in parse_recent_listings(listing or "", today) if _key(o["company"]) == _key(found["company"])), None)
    return {**found, "listed": {"symbol": listed["symbol"], "listing_date": listed["listing_date"]} if listed else None}


PERFORMANCE_DAYS = 90
_BHAVCOPY = "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{day:%d%m%Y}.csv"
Opening = dict[str, tuple[float, float, float]]  # symbol -> (issue or base price, listing-day open, listing-day close)


def listing_day_rows(text: str, symbols: set[str]) -> Opening:
    """From a listing day's bhavcopy: NSE prints the issue price (the base price for a demerger) as the previous close."""
    out: Opening = {}
    for row in csv.DictReader(io.StringIO(text)):
        r = {(k or "").strip(): (v or "").strip() for k, v in row.items()}
        if r.get("SYMBOL") in symbols:
            try:
                out[r["SYMBOL"]] = (float(r["PREV_CLOSE"]), float(r["OPEN_PRICE"]), float(r["CLOSE_PRICE"]))
            except (KeyError, ValueError):
                continue
    return out


async def _listing_day(client: httpx.AsyncClient, redis: Any, day: date, symbols: set[str]) -> Opening:
    key = f"ipo-listing-day:{day.isoformat()}"
    if cached := await redis.get(key):
        return {s: tuple(v) for s, v in json.loads(cached).items()}  # type: ignore[misc]
    try:
        resp = await client.get(_BHAVCOPY.format(day=day))
        resp.raise_for_status()
    except httpx.HTTPError as e:
        logger.warning(f"Listing-day bhavcopy for {day} unavailable: {type(e).__name__}")
        return {}
    rows = listing_day_rows(resp.text, symbols)
    await redis.set(key, json.dumps(rows), ex=400 * 86400)  # a past day's prices never change
    return rows


async def listed_performance(redis: Any, today: date, latest: dict[str, float]) -> list[dict] | None:
    """How each listing of the last PERFORMANCE_DAYS did: listing-day gain, and since, from NSE's archive files.
    `latest` maps SYMBOL.NS to today's price. None when NSE's listing file is unreachable."""
    async with httpx.AsyncClient(headers={"User-Agent": "Mozilla/5.0"}, timeout=30, follow_redirects=True) as client:
        listing = await _text(client, NSE_EQUITY_LIST)
        if listing is None:
            return None
        listed = parse_recent_listings(listing, today, PERFORMANCE_DAYS)
        by_day: dict[str, set[str]] = {}
        for o in listed:
            by_day.setdefault(o["listing_date"], set()).add(o["symbol"])
        gate = asyncio.Semaphore(4)

        async def day_rows(day: str) -> Opening:
            async with gate:
                return await _listing_day(client, redis, date.fromisoformat(day), by_day[day])

        days = list(by_day)
        found: Opening = {}
        for rows in await asyncio.gather(*(day_rows(d) for d in days)):
            found.update(rows)
    out = []
    for o in listed:
        if (prices := found.get(o["symbol"])) is None:
            continue  # listed today (no file yet), or no trades
        issue, open_, close = prices
        now = latest.get(f"{o['symbol']}.NS")
        out.append({
            "symbol": o["symbol"], "company": o["company"], "listing_date": o["listing_date"], "issue_price": issue,
            "listing_open": open_, "listing_close": close, "listing_gain_pct": round((open_ / issue - 1) * 100, 2),
            "price": now, "return_pct": round((now / issue - 1) * 100, 2) if now else None,
        })
    return out
