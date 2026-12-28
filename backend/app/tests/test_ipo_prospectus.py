"""Reading an RHP: fixed-wording facts, model figures kept only when printed, the checks, and listing-day prices."""

from datetime import date

import pytest
from redis.asyncio import Redis

from app.core.config import settings
from app.services import ipo_feeds, ipo_prospectus
from app.services.ipo_prospectus import checks, cover_facts, derived, flags, ground

COVER = """RED HERRING PROSPECTUS EXAMPLE FOODS LIMITED
OUR PROMOTERS: ASHA EXAMPLE, RAVI EXAMPLE AND EXAMPLE HOLDINGS PRIVATE LIMITED DETAILS OF THE PUBLIC OFFER
Up to 2,00,000 Equity Shares of face value ₹10 each aggregating up to ₹[●] Lakhs
REGISTRAR TO THE OFFER MUFG Intime India Private Limited (formerly known as Link Intime India Private Limited)
BID/ OFFER OPENS ON Monday, December
28, 2026 BID/ OFFER CLOSES ON Wednesday, December 30, 2026(1)"""
LISTING = "The Equity Shares, once offered, are proposed to be listed on BSE Limited (\u201cBSE\u201d) and the National Stock Exchange"
PROGRAMME = """Bid/Offer Programme Event Indicative Date
Finalisation of Basis of Allotment with the Designated Stock Exchange On or about Thursday,"""
PROGRAMME_NEXT = """December 31, 2026 Initiation of refunds (if any)/unblocking of funds from ASBA Account* On or about Friday, January 1,
2027 Credit of Equity Shares to dematerialised accounts of Allottees On or about Friday, January 1, 2027
Commencement of trading of the Equity Shares on the Stock Exchanges On or about Monday, January 4, 2027"""
SECTIONS = """## Basis for the price (from PDF page 9)
Revenue from operations 12,345.60 10,001.00 Profit after tax 1,234.50 (210.00) Peer: Example Peer Limited EPS 12.40 P/E 31.5
Fresh Issue of up to 2,00,000 Equity Shares Offer for Sale of up to 50,000 Equity Shares Total 2,50,000 ₹ in lakhs
Not more than 50% of the Net Offer to QIBs; not less than 15% to Non-Institutional Bidders; not less than 35% to Retail"""


def _pages() -> list[str]:
    return [COVER, LISTING, "", "", "", "", "", PROGRAMME, PROGRAMME_NEXT]


def test_cover_facts_come_from_fixed_wording_with_their_pages():
    facts = cover_facts(_pages())
    assert [(t["key"], t["date"], t["page"]) for t in facts["timeline"]] == [
        ("opens", "2026-12-28", 1), ("closes", "2026-12-30", 1), ("allotment", "2026-12-31", 8),
        ("refunds", "2027-01-01", 9), ("demat_credit", "2027-01-01", 9), ("listing", "2027-01-04", 9)]
    assert facts["face_value"] == 10 and facts["exchanges"] == ["BSE", "NSE"] and facts["sme"] is False
    assert facts["promoters"] == ["Asha Example", "Ravi Example", "Example Holdings Private Limited"]
    assert facts["registrar"]["name"] == "MUFG Intime" and facts["registrar"]["allotment_url"].startswith("https://")


def _model() -> dict:
    return {
        "lead_managers": ["Example Capital Advisors", "Invented Securities"],  # the second isn't in the text
        "amount_unit": "₹ in lakhs",
        "offer": {"fresh": {"shares": "2,00,000"}, "offer_for_sale": {"shares": "50,000"}, "total": {"shares": "2,50,000"}},
        "financials": {"periods": ["Fiscal 2026", "Fiscal 2025"], "rows": [
            {"name": "Revenue from operations", "values": ["12,345.60", "10,001.00"]},
            {"name": "Profit after tax", "values": ["1,234.50", "(210.00)"]}]},
        "kpis": [{"name": "ROE (%)", "values": ["18.9", None]}],  # 18.9 is made up
        "peers": [{"name": "Example Peer Limited", "eps": "12.40", "pe": "31.5", "ronw": None, "nav": None},
                  {"name": "Unknown Peer Limited", "eps": "1"}],
        "reservation": [{"category": "QIB", "share": "Not more than 50% of the Net Offer"},
                        {"category": "Non-institutional", "share": "not less than 15%"},
                        {"category": "Retail", "share": "not less than 35%"}],
    }


def test_only_figures_and_names_printed_in_the_prospectus_are_kept():
    source = SECTIONS + " Example Capital Advisors"
    tables, kept, dropped = ground(_model(), source)
    assert tables["lead_managers"] == ["Example Capital Advisors"]
    assert tables["financials"]["rows"][1]["values"] == ["1,234.50", "(210.00)"]  # a bracketed loss still matches
    assert tables["kpis"][0]["values"] == [None, None] and [p["name"] for p in tables["peers"]] == ["Example Peer Limited"]
    assert tables["amount_unit"] == "₹ in lakhs" and dropped == 1 and kept == 9
    names = [c["name"] for c in checks(cover_facts(_pages()), tables, kept, dropped)]
    results = dict(zip(names, (c["ok"] for c in checks(cover_facts(_pages()), tables, kept, dropped)), strict=True))
    assert results["Fresh issue plus offer for sale equals the total offer"] is True
    assert results["Dates run in order, from bidding to listing"] is True
    assert results["Reservation for institutions, non-institutions and retail adds up to 100%"] is True
    assert results["Profit is below revenue in every year"] is True
    assert results["Figures read from tables found in the prospectus: 9 of 10"] is False  # one was dropped


def test_checks_catch_a_mismatch_and_say_when_they_cant_tell():
    model = _model() | {"offer": {"fresh": {"shares": "2,00,000"}, "offer_for_sale": {"shares": "50,000"},
                                  "total": {"shares": "12,345.60"}}}
    tables, kept, dropped = ground(model, SECTIONS)
    results = {c["name"]: c["ok"] for c in checks({"timeline": []}, tables, kept, dropped)}
    assert results["Fresh issue plus offer for sale equals the total offer"] is False
    assert results["Dates run in order, from bidding to listing"] is None


def test_listing_day_rows_use_the_previous_close_as_issue_price():
    text = ("SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE\n"
            "NEWCO, EQ, 24-Dec-2026, 425.00, 509.00, 526.00, 495.05, 500.55, 503.80\n"
            "OLDCO, EQ, 24-Dec-2026, 100.00, 101.00, 102.00, 99.00, 100.00, 100.50\n")
    assert ipo_feeds.listing_day_rows(text, {"NEWCO"}) == {"NEWCO": (425.0, 509.0, 503.8)}


def test_sebi_list_skips_addenda_and_keeps_the_filing_number():
    row = ('<tr><td>Dec 19, 2026</td><td><a href="https://www.sebi.gov.in/filings/public-issues/dec-2026/'
           '{slug}_{n}.html" title="{title}">x</a></td></tr>')
    page = (row.format(slug="example-foods-limited-rhp", n=106001, title="Example Foods Limited - Red Herring Prospectus")
            + row.format(slug="example-foods-addendum", n=106002, title="Example Foods Limited - Addendum to RHP"))
    found = ipo_feeds.parse_sebi_rhps(page, date(2026, 12, 28))
    assert [(o["company"], o["filing_id"]) for o in found] == [("Example Foods Limited", "106001")]


@pytest.mark.asyncio
async def test_filing_endpoint_reads_once_and_checks_the_listing_date(client, monkeypatch):
    calls = {"read": 0}

    async def filing(filing_id: str, today: date) -> dict | None:
        if filing_id != "106001":
            return None
        return {"company": "Example Foods Limited", "status": "Prospectus filed 19 Dec", "listed":
                {"symbol": "EXFOODS", "listing_date": "2027-01-05"},
                "document_url": "https://www.sebi.gov.in/filings/public-issues/dec-2026/example-foods-limited-rhp_106001.html"}

    async def read(url: str) -> dict:
        calls["read"] += 1
        tables, kept, dropped = ground(_model(), SECTIONS)
        facts = cover_facts(_pages())
        return {**facts, **tables, "checks": checks(facts, tables, kept, dropped), "pages": 9}

    monkeypatch.setattr(ipo_feeds, "sebi_filing", filing)
    monkeypatch.setattr(ipo_prospectus, "prospectus", read)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    redis = Redis.from_url(settings.redis_url)
    await redis.delete("ipo-prospectus:v2:106001")
    try:
        first = await client.get("/api/v1/market/ipos/filings/106001", headers=headers)
        assert first.status_code == 200, first.text
        body = first.json()
        assert body["company"] == "Example Foods Limited" and body["timeline"][-1]["date"] == "2027-01-04"
        assert body["checks"][-1] == {"name": "Listed on NSE on the date the prospectus planned (it was 1 day late)", "ok": False}
        await client.get("/api/v1/market/ipos/filings/106001", headers=headers)
        assert calls["read"] == 1  # cached: one paid read per prospectus
        assert (await client.get("/api/v1/market/ipos/filings/999999", headers=headers)).status_code == 404
        assert (await client.get("/api/v1/market/ipos/filings/abc", headers=headers)).status_code == 422
    finally:
        await redis.delete("ipo-prospectus:v2:106001")
        await redis.aclose()


def test_placeholders_are_blank_not_dropped_and_units_dont_break_the_sums():
    model = {"offer": {"fresh": {"shares": "[●]", "amount": "5000.00 million"}, "offer_for_sale": {"amount": "null"},
                       "total": {"amount": "5,000.00"}}, "lead_managers": ["Example Capital\nAdvisors Limited"]}
    tables, kept, dropped = ground(model, "Fresh Issue of ₹5,000.00 million Example Capital Advisors Limited")
    assert tables["offer"]["fresh"] == {"shares": None, "amount": "5000.00"} and (kept, dropped) == (2, 0)
    assert tables["lead_managers"] == ["Example Capital Advisors Limited"]
    assert checks({"timeline": []}, tables | {"reservation": [], "financials": {"rows": []}}, kept, dropped)[0]["ok"] is True


def test_ratios_and_flags_are_worked_out_from_the_checked_figures():
    tables, _, _ = ground(_model() | {"eps": {"period": "Fiscal 2026", "basic": "12.40"}}, SECTIONS)
    assert tables["eps"] == {"period": "Fiscal 2026", "basic": "12.40"}
    rows = {r["name"]: r["values"] for r in derived(tables)}
    assert rows["Revenue growth (%)"] == ["23.4", None]  # no year before Fiscal 2025 to compare with
    assert rows["Profit margin (%)"] == ["10.0", "-2.1"] and "Profit growth (%)" not in rows  # growth from a loss isn't a %
    found = flags(tables, {"Summary financials": 9})
    assert {"tone": "warn", "text": "Made a loss in Fiscal 2025.", "page": 9} in found
    assert not any("selling" in f["text"] for f in found)  # 20% offer for sale isn't flagged


def test_flags_for_selling_holders_debt_and_falling_revenue():
    source = "Fiscal 2026 Fiscal 2025 Six months 90.00 120.00 60.00 5.00 4.00 1.00 300.00 100.00 250.00 Repayment of borrowings 75.00 (₹ in crore)"
    model = {"amount_unit": "₹ in crore", "offer": {"offer_for_sale": {"amount": "75.00"}, "total": {"amount": "100.00"}},
             "financials": {"periods": ["Six months ended September 30, 2026", "Fiscal 2026", "Fiscal 2025"], "rows": [
                 {"name": "Revenue from operations", "values": ["60.00", "90.00", "120.00"]},
                 {"name": "Profit after tax", "values": ["1.00", "5.00", "4.00"]},
                 {"name": "Net worth", "values": ["100.00", "100.00", "100.00"]},
                 {"name": "Total borrowings", "values": ["250.00", "300.00", "90.00"]}]},
             "objects": [{"purpose": "Repayment of borrowings", "amount": "75.00"}]}
    tables, _, dropped = ground(model, source)
    assert dropped == 0
    rows = {r["name"]: r["values"] for r in derived(tables)}
    assert rows["Revenue growth (%)"] == [None, "-25.0", None]  # the part-year isn't compared with a full year
    texts = [f["text"] for f in flags(tables, {"Objects of the offer": 40})]
    assert texts == ["75% of the offer is existing shareholders selling; that money doesn't reach the company.",
                     "Revenue fell 25% in the latest full year.", "Borrowings are 3.00 times net worth (Fiscal 2026).",
                     "Part of the money goes to repaying loans rather than growing the business (₹75.00 crore)."]
