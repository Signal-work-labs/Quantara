"""Facts from an IPO's red herring prospectus (RHP) on SEBI's site, which the server can reach (NSE's IPO pages refuse it).

Fixed wording first: the dates, face value, exchanges, registrar and (when the cover lists them) promoters come from
patterns every RHP prints the same way. The model reads the rest (offer sizes, which covers lay out too differently to
pattern-match, and the tables: financials, KPIs, peers, reservation, promoter holding, uses of the money), and each
figure or name it returns must appear in the prospectus text, or it is dropped. `checks` says
what was verified, so the page can show it.
"""

import asyncio
import io
import json
import re
from datetime import date, datetime
from typing import Any

import httpx
from openai import AsyncOpenAI, OpenAIError
from pypdf import PdfReader

from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger(__name__)

FILING = re.compile(r"https://www\.sebi\.gov\.in/filings/public-issues/[a-z]{3}-\d{4}/[A-Za-z0-9-]+_(\d{3,9})\.html")
PDF = re.compile(r"file=(https://www\.sebi\.gov\.in/sebi_data/attachdocs/[a-z]{3}-\d{4}/\d+\.pdf)")
MAX_PDF_BYTES = 80 * 1024 * 1024
_HEADERS = {"User-Agent": "Quantara/1.0 (personal research app)"}

# Registrar -> where an applicant checks allotment. Matched on the cover; first hit wins.
REGISTRARS = (
    ("KFin Technologies", r"KFin\s*Technologies|Kfintech", "https://ipostatus.kfintech.com/"),
    ("MUFG Intime", r"MUFG\s*Intime|Link\s*Intime", "https://in.mpms.mufg.com/Initial_Offer/public-issues.html"),
    # shortcut: Bigshare refuses scripted requests, so this link is unchecked; it opens in a browser
    ("Bigshare Services", r"Bigshare\s*Services", "https://ipo.bigshareonline.com/IPO_Status.html"),
    ("Skyline Financial Services", r"Skyline\s*Financial", "https://www.skylinerta.com/ipo.php"),
    ("Cameo Corporate Services", r"Cameo\s*Corporate", "https://ipo.cameoindia.com/"),
    ("Purva Sharegistry", r"Purva\s*Sharegistry", "https://www.purvashare.com/investor-service/ipo-query"),
    ("Maashitla Securities", r"Maashitla", "https://maashitla.com/allotment-status/public-issues"),
)
EXCHANGE_CHECKS = (
    ("BSE", "https://www.bseindia.com/investors/appli_check.aspx"),
    ("NSE", "https://www.nseindia.com/invest/check-trades-bids-verify-ipo-bids"),
)

_DAY = r"(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s*)?"
_DATE = r"([A-Z][a-z]+\s+\d{1,2},\s*\d{4})"
_SOON = r".{0,160}?On or (?:about|before)\s+" + _DAY + _DATE
TIMELINE = (
    ("opens", "Bidding opens", r"BID\s*/\s*(?:OFFER|ISSUE)\s+OPEN(?:S|ED)\s+ON\s*:?\s*" + _DAY + _DATE),
    ("closes", "Bidding closes", r"BID\s*/\s*(?:OFFER|ISSUE)\s+CLOS(?:ES|ED)\s+ON\s*:?\s*" + _DAY + _DATE),
    ("allotment", "Allotment decided", r"Finali[sz]ation of (?:the )?Basis of Allotment" + _SOON),
    ("refunds", "Refunds and unblocking", r"Initiation of refunds" + _SOON),
    ("demat_credit", "Shares in demat accounts", r"Credit of Equity Shares to (?:the )?\w+ accounts" + _SOON),
    ("listing", "Listing", r"Commencement of trading" + _SOON),
)


def _flat(text: str) -> str:
    return " ".join(text.split())


def _when(text: str) -> date | None:
    try:
        return datetime.strptime(_flat(text), "%B %d, %Y").date()
    except ValueError:
        return None


def _find(pages: list[str], pattern: str, flags: int = re.I) -> tuple[re.Match[str], int] | tuple[None, None]:
    """First match and its 1-based PDF page; a match running over a page break is found on the joined pair."""
    for i, page in enumerate(pages):
        first = _flat(page)
        joined = _flat(first + " " + (pages[i + 1] if i + 1 < len(pages) else ""))
        if m := re.search(pattern, joined, flags):
            return m, i + 1 if m.start() < len(first) else i + 2
    return None, None


def cover_facts(pages: list[str]) -> dict[str, Any]:
    """Everything read with fixed patterns; each fact carries the PDF page it came from."""
    facts: dict[str, Any] = {"timeline": [], "sources": {}}
    for key, label, pattern in TIMELINE:
        m, page = _find(pages, pattern)
        when = _when(m.group(1)) if m else None
        if when:
            facts["timeline"].append({"key": key, "label": label, "date": when.isoformat(), "page": page})
    head = pages[:6]  # the cover and its continuation; offer sizes vary too much there, so the model reads them
    m, page = _find(head, r"face value (?:of )?₹\s?(\d+(?:\.\d+)?) each")
    if m:
        facts["face_value"], facts["sources"]["face_value"] = float(m.group(1)), page
    m, page = _find(head, r"OUR PROMOTERS?\s*:\s*(.{3,300}?)\s+(?:DETAILS OF|THE OFFER|THE ISSUE)")
    if m:
        names = re.split(r",\s*|\s+AND\s+", m.group(1).strip())
        facts["promoters"], facts["sources"]["promoters"] = [n.strip().title() for n in names if n.strip()], page
    m, page = _find(pages, r"proposed to be listed on (.{0,220})")
    if m:
        where = m.group(1)
        sme = re.search(r"SME Platform|EMERGE", where, re.I)
        exchanges = [x for x, word in (("BSE", r"\bBSE\b"), ("NSE", r"\bNSE\b|National Stock Exchange")) if re.search(word, where)]
        facts["exchanges"], facts["sme"], facts["sources"]["exchanges"] = exchanges, bool(sme), page
    for name, pattern, url in REGISTRARS:
        m, page = _find(head, pattern)
        if m:
            facts["registrar"] = {"name": name, "allotment_url": url}
            facts["sources"]["registrar"] = page
            break
    return facts


_PROMPT = """You read tables out of an Indian IPO's red herring prospectus. Copy figures exactly as printed
(same digits, commas and decimals; a negative in brackets stays in brackets). Never compute, convert or round.
If a table or value isn't in the text, use null or []. Return JSON:
{
  "lead_managers": ["book running lead manager names"],
  "promoters": ["promoter names, as on the cover"],
  "offer": {"fresh": {"shares": "...", "amount": "..."}, "offer_for_sale": {"shares": "...", "amount": "..."},
            "total": {"shares": "...", "amount": "..."}},
  "amount_unit": "the unit amounts are stated in, e.g. ₹ in lakhs | ₹ in million | ₹ in crore",
  "objects": [{"purpose": "...", "amount": "as printed"}],
  "financials": {"periods": ["e.g. Fiscal 2026"], "rows": [{"name": "Revenue from operations | EBITDA | Profit after tax | Net worth | Total borrowings", "values": ["one per period"]}]},
  "kpis": [{"name": "e.g. ROE (%)", "values": ["one per financials period"]}],
  "peers": [{"name": "listed peer", "eps": "...", "pe": "...", "ronw": "...", "nav": "..."}],
  "eps": {"period": "the latest full fiscal year, e.g. Fiscal 2026 (not a part-year)", "basic": "the company's own basic EPS in ₹ for that year, from Basis for the offer price"},
  "reservation": [{"category": "QIB | Non-institutional | Retail | Employee", "share": "e.g. Not more than 50% of the Net Offer"}],
  "promoter_holding": {"pre_offer_pct": "...", "post_offer_pct": "..."}
}"""

SECTIONS = {
    "Summary financials": r"SUMMARY (?:OF )?(?:RESTATED |CONSOLIDATED )*FINANCIAL (?:INFORMATION|STATEMENTS|DATA)",
    "Capital structure": r"^\s*CAPITAL STRUCTURE\s*$",
    "Objects of the offer": r"OBJECTS OF THE (?:OFFER|ISSUE)",
    "Basis for the price": r"BASIS (?:FOR|OF) (?:THE )?(?:OFFER|ISSUE) PRICE",
    "Offer structure": r"^\s*(?:OFFER|ISSUE) STRUCTURE\s*$",
}
SECTION_PAGES = 6  # a summary's profit table can sit 5 pages in, after the balance sheet
SECTION_CHARS = 16_000
# The cover's table of intermediaries: lead managers, then the registrar
LEAD_MANAGERS = re.compile(r"BOOK RUNNING LEAD MANAGERS?(.{20,3000}?)REGISTRAR TO THE (?:OFFER|ISSUE)", re.S)


def section_starts(pages: list[str]) -> dict[str, int]:
    """Each table section's first 1-based PDF page, skipping the contents page (it lists every heading early on)."""
    starts = {}
    for title, pattern in SECTIONS.items():
        start = next((i for i, text in enumerate(pages) if i > 5 and re.search(pattern, text[:400], re.M)), None)
        if start is not None:
            starts[title] = start + 1
    return starts


def table_sections(pages: list[str]) -> str:
    """The sections holding the tables, as text for the model."""
    chunks = []
    cover = _flat(" ".join(pages[:4]))
    if m := LEAD_MANAGERS.search(cover):
        chunks.append(f"## Lead managers (from the cover)\n{m.group(1)[:3000]}")
    for title, start in section_starts(pages).items():
        chunks.append(f"## {title} (from PDF page {start})\n{_flat(' '.join(pages[start - 1:start - 1 + SECTION_PAGES]))[:SECTION_CHARS]}")
    return "\n\n".join(chunks)


_NUMBER = re.compile(r"\(?-?\d[\d,]*(?:\.\d+)?\)?")


def _norm(value: str) -> str:
    """'(1,234.50)' and '-1234.5' both -> '-1234.5'; '12.30%' -> '12.3'."""
    v = value.strip().replace(",", "").replace("%", "").replace("₹", "").strip()
    negative = v.startswith("(") and v.endswith(")") or v.startswith("-")
    v = v.strip("()-").strip()
    if "." in v:
        v = v.rstrip("0").rstrip(".")
    return f"-{v}" if negative and v not in ("", "0") else v


def ground(extracted: dict, source: str) -> tuple[dict, int, int]:
    """Keep only figures and names that appear in `source`; returns (kept, figures kept, figures dropped)."""
    numbers = {_norm(n) for n in _NUMBER.findall(source)}
    text = _flat(source).lower()  # a name in a table cell can wrap across lines
    kept = dropped = 0

    def figure(value: Any) -> str | None:
        nonlocal kept, dropped
        found = _NUMBER.search(str(value)) if value is not None else None
        if found is None:
            return None  # blank, "[●]" or "null": the prospectus leaves it open, nothing to check
        if _norm(found.group(0)) in numbers:
            kept += 1
            return found.group(0)  # the number as printed; its unit is amount_unit (or the column)
        dropped += 1
        return None

    def name(value: Any) -> str | None:
        v = _flat(str(value or ""))
        return v if v and v.lower() in text else None

    out: dict[str, Any] = {k: [n for n in map(name, extracted.get(k) or []) if n] for k in ("lead_managers", "promoters")}
    offer = extracted.get("offer") or {}
    out["offer"] = {part: {f: figure((offer.get(part) or {}).get(f)) for f in ("shares", "amount")}
                    for part in ("fresh", "offer_for_sale", "total")}
    unit = str(extracted.get("amount_unit") or "")
    out["amount_unit"] = unit if re.search(r"lakh|million|crore", unit, re.I) and re.search(r"lakh|million|crore", text) else None
    out["objects"] = [{"purpose": p, "amount": figure(o.get("amount"))} for o in extracted.get("objects") or []
                      if isinstance(o, dict) and (p := name(o.get("purpose")) or _flat(str(o.get("purpose") or "")))]
    fin = extracted.get("financials") or {}
    periods = [str(p) for p in fin.get("periods") or []][:5]
    out["financials"] = {"periods": periods, "rows": [
        {"name": str(r.get("name")), "values": [figure(v) for v in (r.get("values") or [])[:len(periods)]]}
        for r in fin.get("rows") or [] if isinstance(r, dict) and r.get("name")]}
    out["kpis"] = [{"name": str(k.get("name")), "values": [figure(v) for v in (k.get("values") or [])[:len(periods)]]}
                   for k in extracted.get("kpis") or [] if isinstance(k, dict) and k.get("name")]
    out["peers"] = [{"name": n, **{f: figure(p.get(f)) for f in ("eps", "pe", "ronw", "nav")}}
                    for p in extracted.get("peers") or [] if isinstance(p, dict) and (n := name(p.get("name")))]
    out["reservation"] = [{"category": str(r.get("category")), "share": s} for r in extracted.get("reservation") or []
                          if isinstance(r, dict) and (s := name(r.get("share")))]
    eps = e if isinstance(e := extracted.get("eps"), dict) else {}
    out["eps"] = {"period": _flat(str(eps.get("period") or "")) or None, "basic": figure(eps.get("basic"))}
    holding = extracted.get("promoter_holding") or {}
    out["promoter_holding"] = {k: figure(holding.get(k)) for k in ("pre_offer_pct", "post_offer_pct")}
    # A purpose the model reworded is kept (it's prose), but its amount must still be printed
    return out, kept, dropped


def _float(v: str) -> float:
    return float(_norm(v))


def _pct(text: str | None) -> float | None:
    m = re.search(r"(\d+(?:\.\d+)?)\s*%", text or "")
    return float(m.group(1)) if m else None


def checks(facts: dict, tables: dict, kept: int, dropped: int) -> list[dict]:
    """What was verified, in words: ok True / False, or None when there wasn't enough to check."""
    out = []
    sizes = None
    for field in ("shares", "amount"):  # an issue states its parts in shares, or in rupees with the shares left [●]
        parts = [tables["offer"][p][field] for p in ("fresh", "offer_for_sale", "total")]
        if parts[2] and (parts[0] or parts[1]):
            fresh, ofs, total = (_float(v) if v else 0.0 for v in parts)
            sizes = abs(fresh + ofs - total) <= max(0.01, total * 1e-6)
            break
    out.append({"name": "Fresh issue plus offer for sale equals the total offer", "ok": sizes})
    dates = [t["date"] for t in facts["timeline"]]
    out.append({"name": "Dates run in order, from bidding to listing", "ok": dates == sorted(dates) if len(dates) >= 2 else None})
    shares = [p for r in tables["reservation"] if r["category"].lower().startswith(("qib", "non", "retail"))
              if (p := _pct(r["share"])) is not None]
    out.append({"name": "Reservation for institutions, non-institutions and retail adds up to 100%",
                "ok": abs(sum(shares) - 100) <= 0.5 if len(shares) == 3 else None})
    rows = {r["name"].lower(): r["values"] for r in tables["financials"]["rows"]}
    revenue = next((v for k, v in rows.items() if k.startswith("revenue")), None)
    profit = next((v for k, v in rows.items() if "profit" in k), None)
    pairs = [(_float(r), _float(p)) for r, p in zip(revenue or [], profit or [], strict=False) if r and p]
    out.append({"name": "Profit is below revenue in every year", "ok": all(p < r for r, p in pairs) if pairs else None})
    out.append({"name": f"Figures read from tables found in the prospectus: {kept} of {kept + dropped}",
                "ok": dropped == 0 if kept + dropped else None})
    return out


def _year(period: str) -> int | None:
    """'Fiscal 2026' / 'FY26' / 'March 31, 2026' -> 2026; a part-year ('six months ended …') -> None."""
    if re.search(r"month|quarter|period|stub", period, re.I):
        return None
    if m := re.search(r"\b((?:19|20)\d{2})\b", period):
        return int(m.group(1))
    m = re.search(r"\bFY\s*'?(\d{2})\b", period, re.I)
    return 2000 + int(m.group(1)) if m else None


def _label(period: str) -> str:
    """'For the year ended March 31, 2026' -> 'Fiscal 2026'; a part-year keeps its own words."""
    return f"Fiscal {y}" if (y := _year(period)) else period


def _row(tables: dict, *starts: str) -> list[float | None]:
    """The first financials row whose name starts with `starts[0]`, else `starts[1]`, …, as numbers (None where blank)."""
    periods = tables["financials"]["periods"]
    for start in starts:
        for r in tables["financials"]["rows"]:
            if r["name"].lower().startswith(start):
                return [_float(v) if v else None for v in r["values"]] + [None] * (len(periods) - len(r["values"]))
    return [None] * len(periods)


PROFIT = ("profit after tax", "restated profit", "net profit", "profit for the", "profit")


def derived(tables: dict) -> list[dict]:
    """Margins, growth and debt worked out from the checked financials, one value per period (None when it can't be)."""
    periods = tables["financials"]["periods"]
    revenue, ebitda, profit = _row(tables, "revenue"), _row(tables, "ebitda"), _row(tables, *PROFIT)
    worth, debt = _row(tables, "net worth"), _row(tables, "total borrowing", "borrowing", "debt")
    years = [_year(p) for p in periods]

    def ratio(a: list[float | None], b: list[float | None], scale: float = 100, digits: int = 1) -> list[str | None]:
        return [f"{x / y * scale:.{digits}f}" if x is not None and y and y > 0 else None for x, y in zip(a, b, strict=True)]

    def growth(row: list[float | None]) -> list[str | None]:
        by_year = {y: v for y, v in zip(years, row, strict=True) if y is not None and v is not None}
        return [f"{(v / by_year[y - 1] - 1) * 100:.1f}" if y is not None and v is not None and by_year.get(y - 1, 0) > 0 else None
                for y, v in zip(years, row, strict=True)]

    rows = [("Revenue growth (%)", growth(revenue)), ("Profit growth (%)", growth(profit)),
            ("EBITDA margin (%)", ratio(ebitda, revenue)), ("Profit margin (%)", ratio(profit, revenue)),
            ("Borrowings to net worth", ratio(debt, worth, 1, 2))]
    return [{"name": n, "values": v} for n, v in rows if any(v)]


def flags(tables: dict, starts: dict[str, int]) -> list[dict]:
    """Plain facts worth weighing, each from a checked figure and the section's page. tone: good | warn."""
    out = []
    fin, objects = starts.get("Summary financials"), starts.get("Objects of the offer")
    offer = tables["offer"]
    for field in ("amount", "shares"):
        total, fresh, ofs = (offer[p][field] for p in ("total", "fresh", "offer_for_sale"))
        if total and _float(total) > 0 and (fresh or ofs):
            share = _float(ofs) / _float(total) if ofs else 0.0
            if share >= 0.5:
                out.append({"tone": "warn", "text": f"{share:.0%} of the offer is existing shareholders selling; that money doesn't reach the company.",
                            "page": starts.get("Offer structure")})
            elif not ofs and fresh and _float(fresh) == _float(total):
                out.append({"tone": "good", "text": "All of the offer is new shares: the money goes to the company.", "page": starts.get("Offer structure")})
            break
    periods = tables["financials"]["periods"]
    profit, revenue, worth = _row(tables, *PROFIT), _row(tables, "revenue"), _row(tables, "net worth")
    if losses := [p for p, v in zip(periods, profit, strict=True) if v is not None and v < 0]:
        out.append({"tone": "warn", "text": f"Made a loss in {', '.join(map(_label, losses))}.", "page": fin})
    if any(v is not None and v < 0 for v in worth):
        out.append({"tone": "warn", "text": "Net worth was negative in at least one period.", "page": fin})
    full = sorted((y, r, p) for y, r, p in zip(map(_year, periods), revenue, profit, strict=True) if y is not None and r is not None and p is not None)
    if len(full) >= 2:
        r0, r1 = full[-2][1], full[-1][1]
        if 0 < r0 and r1 < r0 * 0.95:  # a dip under 5% is noise, not a warning
            out.append({"tone": "warn", "text": f"Revenue fell {1 - r1 / r0:.0%} in the latest full year.", "page": fin})
        elif all(b[1] > a[1] and b[2] > a[2] for a, b in zip(full, full[1:], strict=False)):
            out.append({"tone": "good", "text": "Revenue and profit rose every full year shown.", "page": fin})
    years = [_year(p) for p in periods]
    if any(years):
        latest = years.index(max(y for y in years if y))
        row = next((r["values"] for r in derived(tables) if r["name"] == "Borrowings to net worth"), [None] * len(periods))
        if (times := row[latest]) and float(times) > 1:
            out.append({"tone": "warn", "text": f"Borrowings are {times} times net worth ({_label(periods[latest])}).", "page": fin})
    repay = [o for o in tables["objects"] if re.search(r"repay|prepay|borrowing", o["purpose"], re.I)]
    if repay:
        scale = m.group(0).lower() if (m := re.search(r"lakh|million|crore", tables["amount_unit"] or "", re.I)) else ""
        amounts = ", ".join(f"₹{o['amount']} {scale}".strip() for o in repay if o["amount"])
        out.append({"tone": "warn", "text": f"Part of the money goes to repaying loans rather than growing the business{f' ({amounts})' if amounts else ''}.",
                    "page": objects})
    return out


async def read_pages(filing_url: str) -> list[str]:
    """The RHP's page texts, from SEBI's filing page (which embeds the PDF). Raises LookupError when it can't be read."""
    if not FILING.fullmatch(filing_url):
        raise LookupError("Not a SEBI public-issue filing")
    data = bytearray()
    for attempt in range(3):  # SEBI's server often drops a large download part way through
        try:
            async with httpx.AsyncClient(headers=_HEADERS, timeout=60, follow_redirects=False) as client:
                page = (await client.get(filing_url)).text
                if not (m := PDF.search(page)):
                    raise LookupError("SEBI's filing page has no prospectus PDF")
                data = bytearray()
                async with client.stream("GET", m.group(1)) as resp:
                    resp.raise_for_status()
                    async for part in resp.aiter_bytes(1 << 16):
                        data.extend(part)
                        if len(data) > MAX_PDF_BYTES:
                            raise LookupError("The prospectus is too large to read")
            break
        except httpx.HTTPError as e:
            if attempt == 2:
                raise LookupError(f"SEBI's site couldn't be reached ({type(e).__name__})") from e
    return await asyncio.to_thread(lambda: [p.extract_text() or "" for p in PdfReader(io.BytesIO(bytes(data))).pages])


async def read_tables(sections: str) -> dict:
    try:
        resp = await AsyncOpenAI(api_key=settings.openai_api_key).chat.completions.create(
            model=settings.openai_model, temperature=0, response_format={"type": "json_object"},
            messages=[{"role": "system", "content": _PROMPT}, {"role": "user", "content": sections}],
        )
        parsed = json.loads(resp.choices[0].message.content or "{}")
        return parsed if isinstance(parsed, dict) else {}
    except (OpenAIError, json.JSONDecodeError) as e:
        logger.warning(f"Prospectus tables unreadable: {type(e).__name__}")
        return {}


async def prospectus(filing_url: str) -> dict:
    """Facts, tables and checks for one RHP. One paid model call; the caller caches the result."""
    pages = await read_pages(filing_url)
    facts = cover_facts(pages)
    sections, starts = table_sections(pages), section_starts(pages)
    tables, kept, dropped = ground(await read_tables(sections) if sections else {}, sections)
    promoters = facts.get("promoters") or tables["promoters"]  # the cover's own list beats the model's
    facts["sources"] |= {"eps": starts.get("Basis for the price"), "financials": starts.get("Summary financials")}
    return {**facts, **tables, "promoters": promoters, "checks": checks(facts, tables, kept, dropped), "pages": len(pages),
            "derived": derived(tables), "flags": flags(tables, starts)}
