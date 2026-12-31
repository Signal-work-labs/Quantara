"""IPO analysis from NSE issue data and the prospectus."""

import pytest

from app.services import ipo_analysis, nse_market
from app.services.ipo_analysis import (
    company_profile,
    ipo_timeline,
    issue_facts,
    issue_pros_cons,
    parse_issue,
    rhp_sections,
    worked_out_valuation,
)


def _detail(size: str, cats: list[tuple[str, str]], segment: str = "EQUITY") -> dict:
    return {
        "companyName": "Steel Co Limited",
        "metaInfo": {"symbol": "STEEL", "industry": "Iron & Steel Products", "segment": segment},
        "issueInfo": {"dataList": [
            {"title": "Issue Size", "value": f'"{size}"'},
            {"title": "Price Range", "value": "Rs. 78/- to Rs. 82/- per Equity Share"},
            {"title": "Bid Lot", "value": "182 Equity Shares and in multiples thereof"},
            {"title": "Red Herring Prospectus", "value": "https://nsearchives.nseindia.com/content/ipo/RHP_STEEL.zip"},
        ]},
        "activeCat": {"dataList": [{"category": "Category", "noOfTotalMeant": "No. of times"}]
                      + [{"category": c, "noOfTotalMeant": t} for c, t in cats]},
    }


CATS = [("Qualified Institutional Buyers(QIBs)", "35.49"), ("Foreign Institutional Investors(FIIs)", ""),
        ("Non Institutional Investors", "158.31"), ("Non Institutional Investors(Bid amount of more than Ten Lakh Rupees)", "183.5"),
        ("Retail Individual Investors(RIIs)", "33.73"), ("Total", "60.77")]


def test_fresh_issue_in_rupees_and_strong_demand():
    issue = parse_issue(_detail("Initial Public Offer comprising of Fresh Issue aggregating upto Rs. 1,830.57 million (including Anchor portion)", CATS))
    assert issue["fresh_issue_crore"] == 183.06 and issue["offer_for_sale_share"] == 0
    assert issue["subscription"] == {"qib": 35.49, "nii": 158.31, "nii_big": 183.5, "retail": 33.73, "total": 60.77}
    pros, cons = issue_pros_cons(issue)
    assert "Institutions bid 35.5x their quota" in pros and any("no existing holder is selling" in p for p in pros) and cons == []


def test_offer_for_sale_in_shares_crore_mix_and_sme_zeros():
    shares = parse_issue(_detail("Fresh Issue of up to 10,00,000 Equity Shares and Offer for sale of up to 30,00,000 Equity Shares", [("Total", "0.00")], "SME"))
    assert shares["offer_for_sale_share"] == 0.75 and shares["subscription"] == {}  # zeros mean no data
    pros, cons = issue_pros_cons(shares)
    assert any("75% of the issue is existing shareholders selling" in c for c in cons)
    assert any("SME platform" in c for c in cons)
    money = parse_issue(_detail("Fresh Issue aggregating up to ₹ 500 crore and an Offer for Sale aggregating up to ₹ 1,500 crore", []))
    assert money["fresh_issue_crore"] == 500 and money["offer_for_sale_crore"] == 1500 and money["offer_for_sale_share"] == 0.75


def test_prospectus_sections_skip_the_contents_page():
    pages = ["cover"] * 3 + ["TABLE OF CONTENTS BASIS FOR ISSUE PRICE 133"] + ["filler"] * 6
    pages += ["BASIS FOR ISSUE PRICE\nEPS 4.2 P/E at upper band 19.5x vs peers 28x"] + ["filler"] * 3
    text = rhp_sections(pages)
    assert "## Basis for the price" in text and "P/E at upper band 19.5x" in text and "TABLE OF CONTENTS" not in text


def test_valuation_is_worked_out_from_the_prospectus_eps_and_peers():
    facts = {"eps": {"period": "Fiscal 2026", "basic": "4.10"},
             "peers": [{"name": "A", "pe": "30.00"}, {"name": "B", "pe": "(2.00)"}, {"name": "C", "pe": "34.00"}, {"name": "D", "pe": None}]}
    assert worked_out_valuation("Rs. 78/- to Rs. 82/- per Equity Share", facts) == {
        "upper_price": 82.0, "basic_eps": 4.1, "period": "Fiscal 2026", "pe_at_upper_price": 20.0,
        "peers_median_pe": 32.0, "peers_with_pe": 2}  # a negative P/E (a loss-making peer) isn't a valuation
    assert worked_out_valuation("Rs. 82", {"eps": {"basic": "(1.20)"}}) is None  # a loss: no P/E
    assert worked_out_valuation(None, facts) is None


@pytest.mark.asyncio
async def test_endpoint_merges_rules_with_the_ai_and_caches(client, monkeypatch):
    calls = {"llm": 0}

    async def detail(path: str, ttl: float = 0) -> dict:
        assert path == "api/ipo-detail?symbol=STEEL&series=EQ"
        return _detail("Fresh Issue aggregating upto Rs. 1,830.57 million", CATS)

    async def sections(url):
        return "## Basis for the price\nP/E 19.5x vs peers 28x"

    async def llm(issue, text):
        calls["llm"] += 1
        assert "P/E 19.5x" in text and issue["fresh_issue_crore"] == 183.06
        assert issue["valuation_worked_out"]["pe_at_upper_price"] == 20.0  # from the cached prospectus read
        return {"summary": "Steel maker.", "pros": ["Priced below peers (19.5x vs 28x)"], "cons": ["Cyclical demand"],
                "recommendation": "Apply", "reasoning": "Cheap and in demand.", "confidence": 70}

    monkeypatch.setattr(nse_market, "nse_json", detail)
    monkeypatch.setattr(ipo_analysis, "fetch_rhp_sections", sections)
    monkeypatch.setattr(ipo_analysis, "llm_analysis", llm)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    from redis.asyncio import Redis

    from app.core.config import settings

    redis = Redis.from_url(settings.redis_url)
    await redis.delete("ipo-analysis:STEEL:EQ")
    await redis.set("ipo-prospectus:v2:106002", '{"eps": {"basic": "4.10"}, "peers": []}', ex=60)
    try:
        first = await client.get("/api/v1/market/ipos/steel/analysis?filing_id=106002", headers=headers)
        await _check(client, headers, first, calls)
    finally:
        await redis.delete("ipo-analysis:STEEL:EQ", "ipo-prospectus:v2:106002")
        await redis.aclose()


async def _check(client, headers, first, calls):
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["recommendation"] == "Apply" and body["read_prospectus"] is True
    assert body["pros"][0] == "Institutions bid 35.5x their quota" and "Priced below peers (19.5x vs 28x)" in body["pros"]
    again = await client.get("/api/v1/market/ipos/STEEL/analysis", headers=headers)
    assert again.json()["cached"] is True and calls["llm"] == 1
    assert (await client.get("/api/v1/market/ipos/BAD$/analysis", headers=headers)).status_code in (404, 422)


def test_issue_facts_give_lot_dates_contacts_and_only_nse_links():
    d = _detail("Fresh Issue aggregating upto Rs. 1,830.57 million", CATS)
    d["issueInfo"]["dataList"] += [
        {"title": "Issue Period", "value": "06-Jan-2027 to 08-Jan-2027"},
        {"title": "Face Value", "value": "Rs. 5 per Equity Share"},
        {"title": "Name of the Registrar", "value": '"Example Registry Private Limited"'},
        {"title": "Book Running Lead Managers", "value": "Example Capital Advisors"},
        {"title": "Anchor Allocation Report", "value": "https://nsearchives.nseindia.com/content/ipo/ANCHOR_STEEL.zip"},
        {"title": "Ratios / Basis of Issue Price", "value": "https://example.com/not-nse.zip"},
        {"title": "Remark", "value": "<a href=https://example.com target=new>ignored</a>"},
    ]
    f = issue_facts(d)
    assert f["lot_shares"] == 182 and f["start_date"] == "2027-01-06" and f["end_date"] == "2027-01-08"
    assert f["registrar"] == "Example Registry Private Limited" and f["lead_managers"] == "Example Capital Advisors"
    assert f["anchor_report_url"].endswith("ANCHOR_STEEL.zip") and f["ratios_url"] is None  # never a link off NSE
    assert [s["key"] for s in f["timeline"]] == ["allotment", "refunds", "demat", "listing"]
    sme = _detail("Fresh Issue of up to 10,00,000 Equity Shares", [], "SME")
    sme["issueInfo"]["dataList"] = [{"title": "Lot Size", "value": "1600 Equity Shares"}]
    assert issue_facts(sme)["lot_shares"] == 1600 and issue_facts(sme)["timeline"] == []


def test_timeline_counts_trading_days_past_weekends_and_holidays():
    from datetime import date

    from app.core import market_hours

    market_hours.set_holidays({date(2027, 1, 11)})
    try:
        # closes Friday 8 Jan: allotment Monday 11 is a holiday, so Tuesday 12; listing T+3 is Thursday 14
        steps = {s["key"]: s["date"] for s in ipo_timeline(date(2027, 1, 8))}
        assert steps == {"allotment": "2027-01-12", "refunds": "2027-01-13", "demat": "2027-01-13", "listing": "2027-01-14"}
    finally:
        market_hours.set_holidays(set())


def test_company_profile_reads_the_cover_and_skips_industry_overview():
    cover = ("EXAMPLE STEEL LIMITED CORPORATE IDENTITY NUMBER: U27100MH2010PLC123456 REGISTERED OFFICE CONTACT PERSON "
             "TELEPHONE AND EMAIL WEBSITE 12 Example Road, Andheri East, Mumbai - 400 069, Maharashtra, India. "
             "A Person, Company Secretary E-mail: cs@example.com Telephone: +91 22 1234 5678 www.example.com "
             "OUR PROMOTERS: A PERSON AND B PERSON DETAILS OF THE OFFER TYPE")
    business = ("OUR BUSINESS\nSee Industry Overview on page 100. OVERVIEW We make steel tubes for builders. "
                "We sell across India and export to two countries. More text")
    c = company_profile([cover] + ["filler"] * 7 + [business])
    assert c == {"cin": "U27100MH2010PLC123456", "address": "12 Example Road, Andheri East, Mumbai - 400 069, Maharashtra, India",
                 "email": "cs@example.com", "phone": "+91 22 1234 5678", "website": "www.example.com",
                 "promoters": "A PERSON AND B PERSON",
                 "about": "We make steel tubes for builders. We sell across India and export to two countries."}
    assert company_profile([]) == dict.fromkeys(c, None)


@pytest.mark.asyncio
async def test_issue_and_company_endpoints(client, monkeypatch):
    reads = {"rhp": 0}

    async def detail(path: str, ttl: float = 0) -> dict:
        return _detail("Fresh Issue aggregating upto Rs. 1,830.57 million", CATS) if "STEEL" in path else {}

    async def pages(url):
        reads["rhp"] += 1
        assert url.endswith("RHP_STEEL.zip")
        return ["CIN: U27100MH2010PLC123456 Telephone: 022 1234 5678"]

    monkeypatch.setattr(nse_market, "nse_json", detail)
    monkeypatch.setattr(ipo_analysis, "fetch_rhp_pages", pages)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    from redis.asyncio import Redis

    from app.core.config import settings

    redis = Redis.from_url(settings.redis_url)
    await redis.delete("ipo-company:STEEL:EQ")
    try:
        issue = await client.get("/api/v1/market/ipos/steel/issue", headers=headers)
        assert issue.status_code == 200 and issue.json()["lot_shares"] == 182
        assert (await client.get("/api/v1/market/ipos/NOPE/issue", headers=headers)).status_code == 404
        for _ in range(2):
            company = await client.get("/api/v1/market/ipos/STEEL/company", headers=headers)
            assert company.status_code == 200 and company.json()["cin"] == "U27100MH2010PLC123456"
        assert reads["rhp"] == 1  # the second came from the cache
        assert (await client.get("/api/v1/market/ipos/STEEL/issue")).status_code == 401
    finally:
        await redis.delete("ipo-company:STEEL:EQ")
        await redis.aclose()
