"""NSE's official closing prices, from the daily bhavcopy on its archive host (reachable from the server).

Yahoo's daily history sometimes has no bar for a day a stock did trade: on 9 Dec 2026 about 1,600 NSE stocks had
none. The price job then took the close from two days back as "previous close", so the day's change shown was wrong
(often the wrong sign). Once today's session has begun, previous close for NSE stocks comes from here instead.

Yahoo also has no data at all for many SME (Emerge) stocks; those get their price from the newest bhavcopy.
"""

import asyncio
import csv
import io
import time
from datetime import UTC, date, datetime, timedelta

import httpx

from app.core.logging import get_logger
from app.core.market_hours import IST, nse_traded_today, trading_day

logger = get_logger(__name__)

BHAVCOPY = "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{day:%d%m%Y}.csv"
EQUITY_SERIES = {"EQ", "BE", "BZ", "SM", "ST", "SZ", "RR", "IV"}  # RR: REIT units, IV: InvIT units
# A split or bonus on its ex-date: NSE's close is unadjusted, Yahoo's previous close is adjusted. Keep Yahoo's then;
# a real one-day gap between the two closes is never this large.
MAX_GAP = 0.15
_HEADERS = {"User-Agent": "Mozilla/5.0", "Accept-Encoding": "identity"}
MAX_BHAVCOPY_BYTES = 8 * 1024 * 1024
# The day's file appears in the evening; until a lookup has found the file for the day right before its key,
# look again after this long
RECHECK_SECONDS = 3600
Session = dict[str, tuple[float, float | None]]  # {TICKER.NS: (close, previous close)}
_cache: dict[date, tuple[float, date, Session]] = {}  # key day -> (fetched at, file's day, rows)


def parse_bhavcopy(text: str) -> Session:
    """{TICKER.NS: (close, previous close)} for the equity series (main board and SME)."""
    out: Session = {}
    for row in csv.DictReader(io.StringIO(text)):
        r = {(k or "").strip(): (v or "").strip() for k, v in row.items()}
        if r.get("SERIES") in EQUITY_SERIES and r.get("SYMBOL"):
            try:
                close = float(r["CLOSE_PRICE"])
            except (KeyError, ValueError):
                continue
            try:
                prev: float | None = float(r.get("PREV_CLOSE") or "") or None
            except ValueError:
                prev = None
            out[f"{r['SYMBOL']}.NS"] = (close, prev)
    return out


def _weekday_before(day: date) -> date:
    d = day - timedelta(days=1)
    while not trading_day(d):
        d -= timedelta(days=1)
    return d


async def closes_before(day: date) -> dict[str, float]:
    """Closes from the last trading day before `day`; {} when NSE's archive can't be read."""
    _, rows = await session_before(day)
    return {t: close for t, (close, _) in rows.items()}


async def session_before(day: date) -> tuple[date | None, Session]:
    """The last trading day before `day` and its bhavcopy rows; (None, {}) when NSE's archive can't be read."""
    hit = _cache.get(day)
    if hit and (hit[1] == _weekday_before(day) or time.monotonic() - hit[0] < RECHECK_SECONDS):
        return hit[1], hit[2]
    async with httpx.AsyncClient(headers=_HEADERS, timeout=10, trust_env=False, follow_redirects=False) as client:
        for back in range(1, 10):
            d = day - timedelta(days=back)
            if not trading_day(d):  # no bhavcopy on a weekend or an NSE holiday
                continue
            try:
                async with asyncio.timeout(15), client.stream("GET", BHAVCOPY.format(day=d)) as resp:
                    if resp.status_code == 404:
                        continue
                    if resp.status_code != 200 or resp.headers.get("content-encoding", "identity").lower() != "identity":
                        logger.warning(f"NSE bhavcopy for {d} returned an unsupported response")
                        return None, {}  # never fall back past a day that may have traded
                    payload = bytearray()
                    async for part in resp.aiter_bytes(chunk_size=65536):
                        if len(payload) + len(part) > MAX_BHAVCOPY_BYTES:
                            logger.warning(f"NSE bhavcopy for {d} exceeded the download limit")
                            return None, {}
                        payload.extend(part)
            except (httpx.HTTPError, TimeoutError) as e:
                logger.warning(f"NSE bhavcopy unavailable: {type(e).__name__}")
                return None, {}
            content = payload.decode("utf-8-sig", errors="replace")
            if not content.startswith("SYMBOL"):
                return None, {}
            rows = parse_bhavcopy(content)
            for old in sorted(_cache)[:-2]:  # two keys are in use: today (previous closes) and tomorrow (SME prices)
                del _cache[old]
            _cache[day] = (time.monotonic(), d, rows)
            return d, rows
    return None, {}


async def missing_prices(tickers: list[str], now: datetime | None = None) -> dict[str, tuple[float, float | None, datetime]]:
    """NSE's latest close, previous close and that session's end (naive UTC) for NSE `tickers` Yahoo didn't price."""
    nse = [t for t in tickers if t.endswith(".NS")]
    if not nse:
        return {}
    now = now or datetime.now(UTC)
    day, rows = await session_before(now.astimezone(IST).date() + timedelta(days=1))
    if day is None:
        return {}
    closed_at = datetime.combine(day, datetime.min.time()) + timedelta(hours=10)  # 15:30 IST
    return {t: (*rows[t], closed_at) for t in nse if t in rows}


async def fix_previous_closes(prevs: dict[str, float | None], now: datetime | None = None) -> dict[str, float | None]:
    """Yahoo's previous closes with NSE's official ones put in for NSE stocks, once today's session has begun."""
    now = now or datetime.now(UTC)
    if not nse_traded_today(now) or not any(t.endswith(".NS") for t in prevs):
        return prevs
    _, official = await session_before(now.astimezone(IST).date())
    out = dict(prevs)
    for t, prev in prevs.items():
        close, before = official.get(t, (None, None))
        # A gap over MAX_GAP is a split, unless Yahoo's close is NSE's one from the day before: then Yahoo skipped
        # that day and the stock really moved that much (a 20% circuit, 15 Dec 2026)
        skipped = prev is not None and before is not None and abs(before - prev) < 0.005
        if close and (not prev or abs(close / prev - 1) <= MAX_GAP or skipped):
            out[t] = close
    return out
