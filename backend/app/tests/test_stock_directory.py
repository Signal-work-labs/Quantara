"""The listed-securities directory: parsing the exchange lists and searching beyond tracked stocks."""

import pytest

from app.models.listed_security import ListedSecurity
from app.models.stock import Stock
from app.services import stock_directory
from app.services.stock_directory import (
    parse_bse,
    parse_index_members,
    parse_nse,
    parse_nse_etfs,
    parse_us,
)

NSE = """SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE
TCS,Tata Consultancy Services Limited,EQ,25-AUG-2004,1,1,INE467B01029,1
TMPV,Tata Motors Passenger Vehicles Limited,EQ,14-OCT-2025,2,1,INE155A01022,2
"""
BSE = """TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,FinInstrmNm
2026-11-06,2026-11-06,CM,BSE,STK,532540,INE467B01029,TCS,A,TATA CONSULTANCY SERVICES LTD.
2026-11-06,2026-11-06,CM,BSE,STK,500002,INE117A01099,BSEONLY,A,BSE ONLY LIMITED
2026-11-06,2026-11-06,CM,BSE,MF,900001,INF000000001,SOMEMF,A,SOME FUND
2026-11-06,2026-11-06,CM,BSE,STK,543000,INF204KB14I2,NIFTYBEES,F,Nippon India Mutual Fund
2026-11-06,2026-11-06,CM,BSE,STK,543001,INF769K01AA1,ESG,F,Mirae Asset Mutual Fund
2026-11-06,2026-11-06,CM,BSE,STK,543002,IN9117A01099,BSEONLYPP,A,BSE ONLY LIMITED
"""
NSE_ETF = """Symbol,Underlying Asset,SecurityName,DateofListing,MarketLot,ISINNumber,FaceValue,ETF Underlying,Underlying Key
NIFTYBEES,Nifty 50,NIPINDETFNIFTYBEES,08-Jan-02,1,INF204KB14I2,1,EQUITY,Nifty 50
ITETF,Mirae Asset Nifty IT ETF,MIRAEITETF,20-Jul-23,1,INF769K01KH1,10,EQUITY,Nifty IT
"""
US = """Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares
Y|AAPL|Apple Inc. - Common Stock|Q|Q|N|100|N|N||AAPL|N
Y|BRK.B|Berkshire Hathaway Inc. New Common Stock|N| |N|100|N||BRK.B|BRK.B|N
Y|BRK.A|Berkshire Hathaway Inc. Common Stock|N| |N|1|N||BRK.A|BRK.A|N
Y|GOOGN|Alphabet Inc. - Depositary Shares representing a 1/20th Interest in a Share of Series B Mandatory Convertible Preferred Stock|Q|Q|N|100|N|N||GOOGN|N
Y|TRNZ|Trinity Capital Inc. 7.875% Notes due 2029|Q|G|N|100|N|N||TRNZ|N
Y|ZEOWW|Zeo Energy Corporation - Warrants|Q|S|N|100|N|N||ZEOWW|N
Y|PFBC|Preferred Bank - Common Stock|Q|Q|N|100|N|N||PFBC|N
Y|SPY|SPDR S&P 500 ETF Trust|P| |Y|100|N||SPY|SPY|N
Y|ZXZZT|NASDAQ TEST STOCK|Q|G|N|100|Y|N||ZXZZT|N
Y|ABC$A|Preferred Series A|N| |N|100|N||ABC$A|ABC$A|N
File Creation Time: 1107202600:00|||||||||||
"""


def test_parsers_map_to_yahoo_tickers_and_dedupe_bse_by_isin():
    nse = parse_nse(NSE) + parse_nse_etfs(NSE_ETF)
    assert [r["ticker"] for r in nse] == ["TCS.NS", "TMPV.NS", "NIFTYBEES.NS", "ITETF.NS"]
    assert nse[2]["name"] == "NIFTYBEES – Nifty 50 ETF" and nse[2]["is_etf"]
    assert nse[3]["name"] == "ITETF – Mirae Asset Nifty IT ETF"  # no "ETF ETF"
    bse = {r["ticker"]: r for r in parse_bse(BSE, {r["isin"] for r in nse})}
    # TCS and NIFTYBEES are on NSE (same ISIN), MF isn't a stock; a fund-house-only name leads with its symbol
    assert set(bse) == {"BSEONLY.BO", "ESG.BO", "BSEONLYPP.BO"}
    assert bse["BSEONLYPP.BO"]["name"] == "BSE ONLY LIMITED (Partly Paid)"
    assert bse["ESG.BO"]["name"] == "ESG – Mirae Asset Mutual Fund" and bse["ESG.BO"]["is_etf"]
    us = {r["ticker"]: r for r in parse_us(US)}
    # test issue, $-preferred, depositary preferred, notes, warrants and footer dropped; a bank named Preferred kept
    assert set(us) == {"AAPL", "BRK-B", "BRK-A", "SPY", "PFBC"}
    assert us["AAPL"]["exchange"] == "NASDAQ" and us["SPY"]["is_etf"]
    assert us["AAPL"]["name"] == "Apple Inc." and us["PFBC"]["name"] == "Preferred Bank"
    assert us["BRK-A"]["name"] == "Berkshire Hathaway Inc. Class A" != us["BRK-B"]["name"]


def test_index_members_skip_placeholder_symbols():
    text = "Company Name,Industry,Symbol,Series,ISIN Code\nTCS Ltd.,IT,TCS,EQ,INE467B01029\nDummy HEG Ltd.,X,DUMMYHEG,EQ,X\n"
    assert parse_index_members(text) == [{"ticker": "TCS.NS", "name": "TCS Ltd.", "industry": "IT"}]


async def _headers(client):
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


@pytest.mark.asyncio
async def test_search_reaches_untracked_listings_and_track_starts_tracking(client, db_session):
    db_session.add(Stock(ticker="TCS.NS", name="Tata Consultancy Services Ltd"))
    db_session.add(Stock(ticker="TATAMOTORS.NS", name="Tata Motors Ltd"))  # delisted: no exchange lists it
    db_session.add_all([
        ListedSecurity(ticker="TCS.NS", name="Tata Consultancy Services Limited", exchange="NSE"),
        ListedSecurity(ticker="TMPV.NS", name="Tata Motors Passenger Vehicles Limited", exchange="NSE"),
        ListedSecurity(ticker="TATAPOWER.NS", name="The Tata Power Company Limited", exchange="NSE"),
        ListedSecurity(ticker="TATA", name="Unrelated US Co", exchange="NYSE"),
    ])
    await db_session.commit()
    headers = await _headers(client)

    page = (await client.get("/api/v1/stocks/search?query=tata", headers=headers)).json()
    tickers = [s["ticker"] for s in page["stocks"]]
    assert tickers[0] == "TCS.NS" and page["stocks"][0]["tracked"]  # tracked first, listed once
    assert tickers[1] == "TATA"  # exact symbol beats name matches
    assert set(tickers) == {"TCS.NS", "TATA", "TMPV.NS", "TATAPOWER.NS"} and page["total_count"] == 4
    assert not page["stocks"][1]["tracked"]

    browse = (await client.get("/api/v1/stocks/search", headers=headers)).json()
    assert browse["total_count"] == 4 and browse["stocks"][0]["ticker"] == "TCS.NS"  # no query: everything listed

    india = (await client.get("/api/v1/stocks/search?query=tata&market=in", headers=headers)).json()
    assert "TATA" not in [s["ticker"] for s in india["stocks"]]
    # Data filters only make sense on tracked stocks
    assert (await client.get("/api/v1/stocks/search?query=tata&pe_max=30", headers=headers)).json()["total_count"] == 0

    page2 = (await client.get("/api/v1/stocks/search?query=tata&limit=2&offset=2", headers=headers)).json()
    assert [s["ticker"] for s in page2["stocks"]] == tickers[2:]

    tracked = (await client.get("/api/v1/stocks/search?query=TMPV.NS&track=true", headers=headers)).json()
    assert tracked["stocks"][0]["tracked"] and tracked["stocks"][0]["price"] != "N/A"
    stock = await db_session.get(Stock, "TMPV.NS")
    await db_session.refresh(stock)
    assert stock.name == "Tata Motors Passenger Vehicles Limited"


@pytest.mark.asyncio
async def test_verdict_needs_scores_then_maps_final_score(client, db_session):
    from app.services.recommendation_engine import RecommendationEngine, RecommendationScore

    db_session.add(Stock(ticker="GOOD", name="Good Co", sector="Technology"))
    await db_session.commit()
    headers = await _headers(client)
    unrated = (await client.get("/api/v1/recommendations/GOOD/verdict", headers=headers)).json()
    assert unrated["verdict"] == "Unrated" and unrated["missing"] == ["research report", "risk score"]

    stock = await db_session.get(Stock, "GOOD")
    stock.research_score, stock.risk_score = 90.0, 50.0  # strong research, inside a Moderate band
    await db_session.commit()
    rated = (await client.get("/api/v1/recommendations/GOOD/verdict", headers=headers)).json()
    assert rated["verdict"] == "Buy" and rated["final_score"] > 0 and len(rated["reasons"]) == 2
    assert rated["reasons"][0].startswith("Buy: research outlook 90/100 (a Buy needs 65+)")

    # A Hold says what's missing for a Buy, in the numbers the rules use, and the words agree with the call
    label, reasons = RecommendationEngine().verdict(RecommendationScore(63, 50, 72, 50, 60))
    assert label == "Hold"
    assert reasons == ["Not a Buy yet: research outlook 63/100, a Buy needs 65+",
                       "Good fit with your risk profile (72/100)", "Neutral market signals (50/100)"]
    assert RecommendationEngine().verdict(RecommendationScore(35, 50, 88, 50, 55))[1][0].startswith("Avoid: the research outlook is bearish")

    engine = RecommendationEngine()
    # (research outlook, signals, risk fit, macro, final)
    assert engine.verdict(RecommendationScore(70, 50, 88, 50, 66))[0] == "Buy"
    assert engine.verdict(RecommendationScore(54, 50, 88, 50, 59))[0] == "Hold"  # neutral outlook
    assert engine.verdict(RecommendationScore(70, 50, 30, 50, 60))[0] == "Avoid"  # far outside the risk band
    assert engine.verdict(RecommendationScore(35, 50, 88, 50, 55))[0] == "Avoid"  # bearish outlook
    assert engine.verdict(RecommendationScore(70, 25, 88, 50, 58))[0] == "Avoid"  # bearish signals
    assert engine.verdict(RecommendationScore(42, 50, 55, 50, 50))[0] == "Avoid"  # too risky, no bullish case
    assert engine.verdict(RecommendationScore(58, 50, 55, 50, 56))[0] == "Hold"  # too risky to buy, some upside


@pytest.mark.asyncio
async def test_refresh_loads_every_list_and_names_bare_ticker_stocks(db_session, monkeypatch):
    nifty = ("Company Name,Industry,Symbol,Series,ISIN Code\nTata Consultancy Services Ltd.,Information Technology,TCS,EQ,INE467B01029\n"
             "LG Electronics India Ltd.,Consumer Durables,LGEINDIA,EQ,INE324D01010\n")
    # The SME file spells its headers differently; TMPV in both files (moving boards) is kept once
    sme = ("SYMBOL,NAME_OF_COMPANY,SERIES,DATE_OF_LISTING,PAID_UP_VALUE,ISIN_NUMBER,FACE_VALUE,\n"
           "EXSME,Example Small Co Limited,SM,08-Dec-26,10,INE000S01011,10,\n"
           "TMPV,Tata Motors Passenger Vehicles Limited,ST,14-Oct-25,2,INE155A01022,2,\n")
    pages = {stock_directory.NSE_EQUITY_LIST: NSE, stock_directory.NSE_SME_LIST: sme, stock_directory.NSE_ETF_LIST: NSE_ETF,
             stock_directory.US_LIST: US, stock_directory.INDEX_LIST: nifty}

    async def fake_get(client, url):
        return pages[url]

    async def fake_bhavcopy(client, today):
        return BSE

    monkeypatch.setattr(stock_directory, "_get", fake_get)
    monkeypatch.setattr(stock_directory, "_latest_bhavcopy", fake_bhavcopy)
    db_session.add(Stock(ticker="AAPL", name="AAPL"))  # tracked from a watchlist before it had a name
    await db_session.commit()

    # TCS from the Nifty 500 file, then every other NSE share (TMPV, SME EXSME); ETFs aren't tracked
    assert await stock_directory.refresh_directory(db_session) == {"NSE": 5, "BSE": 3, "US": 5, "newly_tracked": 4}
    assert await db_session.get(Stock, "TMPV.NS") is not None and await db_session.get(Stock, "NIFTYBEES.NS") is None
    sme_row = await db_session.get(ListedSecurity, "EXSME.NS")
    assert sme_row.name == "Example Small Co Limited" and sme_row.isin == "INE000S01011"
    stock = await db_session.get(Stock, "AAPL")
    await db_session.refresh(stock)
    assert stock.name == "Apple Inc."
    tcs = await db_session.get(Stock, "TCS.NS")
    assert tcs is not None and tcs.industry == "Information Technology"  # index members are tracked, with NSE's industry
    tcs.industry = "Information Technology Services"  # Yahoo's, from before
    await db_session.commit()
    assert await stock_directory.refresh_directory(db_session) == {"NSE": 5, "BSE": 3, "US": 5, "newly_tracked": 0}
    await db_session.refresh(tcs)
    assert tcs.industry == "Information Technology"  # NSE's grouping wins, so Indian peers share one vocabulary

    pages[stock_directory.NSE_SME_LIST] = None  # SME list down: yesterday's NSE rows stay
    assert "NSE" not in await stock_directory.refresh_directory(db_session)
    assert await db_session.get(ListedSecurity, "EXSME.NS") is not None


def test_bhavcopy_prices_reach_untracked_rows():
    from app.api.v1.research import _directory_item
    from app.services.stock_directory import parse_bse_prices

    prices = parse_bse_prices(
        "TradDt,FinInstrmTp,ISIN,TckrSymb,ClsPric,PrvsClsgPric\n"
        "2026-11-06,STK,INE155A01022,TMPV,412.50,400.00\n"
        "2026-11-06,STK,INE000000000,BAD,not-a-price,1\n"
    )
    assert set(prices) == {"INE155A01022"} and prices["INE155A01022"]["close"] == 412.5

    row = ListedSecurity(ticker="TMPV.NS", name="Tata Motors Passenger Vehicles Limited", exchange="NSE",
                         **prices["INE155A01022"])
    item = _directory_item(row)
    assert item.price == "₹412.50" and item.change_pct == 3.12 and item.status == "up" and not item.tracked
    assert _directory_item(ListedSecurity(ticker="AAPL", name="Apple Inc.", exchange="NASDAQ")).price == "N/A"


@pytest.mark.asyncio
async def test_typed_tickers_resolve_to_the_indian_listing_first(client, db_session):
    from app.services.stock_lookup import resolve_ticker

    db_session.add_all([
        ListedSecurity(ticker="ITC.NS", name="ITC Limited", exchange="NSE", isin="INE154A01025"),
        ListedSecurity(ticker="ITC.BO", name="ITC Limited", exchange="BSE", isin="INE154A01025"),
        ListedSecurity(ticker="INFY.NS", name="Infosys Limited", exchange="NSE"),
        ListedSecurity(ticker="INFY", name="Infosys Limited American Depositary Shares", exchange="NYSE"),
        ListedSecurity(ticker="AAPL", name="Apple Inc.", exchange="NASDAQ"),
        ListedSecurity(ticker="SBIN.NS", name="State Bank of India", exchange="NSE"),
        ListedSecurity(ticker="SSB", name="SouthState Bank Corporation", exchange="NYSE"),
        ListedSecurity(ticker="ANF", name="Abercrombie & Fitch Company", exchange="NYSE"),
        ListedSecurity(ticker="BRK-B", name="Berkshire Hathaway Inc. Class B", exchange="NYSE"),
    ])
    await db_session.commit()

    for typed, meant in [("ITC", "ITC.NS"), ("itc", "ITC.NS"), ("INFY", "INFY.NS"), ("AAPL", "AAPL"),
                         ("infosys", "INFY.NS"), ("state bank", "SBIN.NS"), ("BRK.B", "BRK-B"), ("zzzz", None),
                         ("INE154A01025", "ITC.NS"), ("INE000A01010", None), ("ITC-F", "ITC.NS")]:
        assert await resolve_ticker(db_session, typed) == meant, typed

    headers = await _headers(client)
    resolved = (await client.get("/api/v1/stocks/resolve?q=itc", headers=headers)).json()
    assert resolved == {"ticker": "ITC.NS", "name": "ITC Limited", "exchange": "NSE"}
    assert (await client.get("/api/v1/stocks/resolve?q=zzzz", headers=headers)).status_code == 404
    # A ticker in a URL never falls back to a name: a typo opens "not listed", not another company
    assert (await client.get("/api/v1/stocks/resolve?q=infosys&exact=true", headers=headers)).status_code == 404
    assert (await client.get("/api/v1/stocks/resolve?q=itc&exact=true", headers=headers)).json()["ticker"] == "ITC.NS"
    # No research (a paid, made-up report) for a name no exchange lists, such as one before its IPO
    assert (await client.get("/api/v1/stocks/ZZZZ/research", headers=headers)).status_code == 404
    # Nor a risk score built from default inputs, which the stock page reads as "not found"
    assert (await client.get("/api/v1/stocks/ZZZZ/risk", headers=headers)).status_code == 404

    # Search: a whole-word name match beats a US bank; "itc" inside "Fitch" comes last
    page = (await client.get("/api/v1/stocks/search?query=state bank", headers=headers)).json()
    assert page["stocks"][0]["ticker"] == "SBIN.NS"
    itc = [s["ticker"] for s in (await client.get("/api/v1/stocks/search?query=ITC", headers=headers)).json()["stocks"]]
    assert itc[0] == "ITC.NS" and itc[-1] == "ANF"

    # Watching "ITC" watches the NSE share
    added = await client.post("/api/v1/watchlist/", json={"ticker": "ITC"}, headers=headers)
    assert [i["ticker"] for i in added.json()["items"]] == ["ITC.NS"]


@pytest.mark.asyncio
async def test_data_health_flags_prices_a_stopped_job_left_behind(client, db_session):
    from datetime import timedelta

    from app.core.clock import utcnow
    from app.core.market_hours import quote_cutoffs

    db_session.add(Stock(ticker="OLD.NS", price=1.0, price_updated_at=utcnow() - timedelta(hours=50)))
    await db_session.commit()
    headers = await _headers(client)
    health = (await client.get("/api/v1/market/data-health", headers=headers)).json()
    assert health["prices_stale"] is True and health["directory_stale"] is False

    # Stamped with the trade's time: the last session's close is current all evening, not stale after 2 hours
    cutoff = quote_cutoffs(utcnow())[0]
    stock = await db_session.get(Stock, "OLD.NS")
    stock.price_updated_at = cutoff + timedelta(minutes=1)
    await db_session.commit()
    assert (await client.get("/api/v1/market/data-health", headers=headers)).json()["prices_stale"] is False
    stock.price_updated_at = cutoff - timedelta(minutes=1)
    await db_session.commit()
    assert (await client.get("/api/v1/market/data-health", headers=headers)).json()["prices_stale"] is True


@pytest.mark.asyncio
async def test_screener_filters_and_sorts_on_fundamentals(client, db_session):
    from app.core.clock import utcnow

    observed = utcnow()
    db_session.add_all([
        Stock(ticker="QUAL.NS", name="Quality", price=100, price_updated_at=observed, roe_pct=28.0, debt_to_equity=0.1, revenue_growth_pct=15.0, return_1y_pct=12.0),
        Stock(ticker="LEVER.NS", name="Levered", price=100, price_updated_at=observed, roe_pct=22.0, debt_to_equity=2.5, revenue_growth_pct=20.0, return_1y_pct=-5.0),
        Stock(ticker="SLOW.NS", name="Slow", price=100, price_updated_at=observed, roe_pct=9.0, debt_to_equity=0.0, revenue_growth_pct=2.0, return_1y_pct=3.0),
        Stock(ticker="NODATA.NS", name="No data", price=100, price_updated_at=observed),
        ListedSecurity(ticker="UNTRACKED.NS", name="Untracked", exchange="NSE"),
        # Tracked stocks show only while an exchange lists them (delisted ones are hidden)
        *(ListedSecurity(ticker=t, name=t, exchange="NSE") for t in ["QUAL.NS", "LEVER.NS", "SLOW.NS", "NODATA.NS"]),
    ])
    await db_session.commit()
    headers = await _headers(client)

    async def tickers(params: str) -> list[str]:
        return [s["ticker"] for s in (await client.get(f"/api/v1/stocks/search?{params}", headers=headers)).json()["stocks"]]

    # "Quality compounders": ROE >= 15%, debt/equity <= 0.5, growth >= 10%; directory rows are left out
    assert await tickers("roe_min=15&debt_to_equity_max=0.5&revenue_growth_min=10") == ["QUAL.NS"]
    assert await tickers("roe_min=15&sort=-roe") == ["QUAL.NS", "LEVER.NS"]
    best_return = await tickers("sort=-return_1y")
    assert best_return[:3] == ["QUAL.NS", "SLOW.NS", "LEVER.NS"] and best_return[3] == "NODATA.NS"  # no data sorts last
    assert (await client.get("/api/v1/stocks/search?sort=drop_table", headers=headers)).status_code == 422

    # Strength: the share of tracked NSE stocks (with a 1-year return) each one beat, 0-100
    rows = {r["ticker"]: r["strength"] for r in (await client.get("/api/v1/stocks/search?sort=-strength", headers=headers)).json()["stocks"]}
    assert list(rows) == ["QUAL.NS", "SLOW.NS", "LEVER.NS"] and rows == {"QUAL.NS": 100, "SLOW.NS": 50, "LEVER.NS": 0}
    assert await tickers("strength_min=50&sort=-strength") == ["QUAL.NS", "SLOW.NS"]
    assert (await client.get("/api/v1/stocks/search?strength_min=101", headers=headers)).status_code == 422

    qual = await db_session.get(Stock, "QUAL.NS")
    qual.roce_pct, qual.revenue_cagr_3y_pct, qual.promoter_change_pp = 31.0, 14.0, 1.5
    await db_session.commit()
    assert await tickers("roce_min=20&revenue_cagr_3y_min=10&promoter_change_min=0") == ["QUAL.NS"]
    assert (await tickers("sort=-roce"))[0] == "QUAL.NS"


@pytest.mark.asyncio
async def test_symbols_with_an_ampersand_can_be_held_and_watched(client, db_session):
    # As a broker export lists them: bare NSE symbols, one with "&" (M&M)
    db_session.add_all([
        ListedSecurity(ticker="M&M.NS", name="Mahindra & Mahindra Limited", exchange="NSE"),
        ListedSecurity(ticker="ITC.NS", name="ITC Limited", exchange="NSE"),
        Stock(ticker="M&M.NS", name="Mahindra & Mahindra Limited", price=3000.0),
        Stock(ticker="ITC.NS", name="ITC Limited", price=400.0),
    ])
    await db_session.commit()
    headers = await _headers(client)

    created = await client.post("/api/v1/portfolio/", headers=headers, json={
        "name": "My holdings", "initial_investment": 31000,
        "positions": [{"ticker": "M&M", "shares": 10, "cost_basis": 2800}, {"ticker": "ITC", "shares": 25, "cost_basis": 120}],
    })
    assert created.status_code == 201, created.text
    held = {p["ticker"]: p for p in created.json()["positions"]}
    assert set(held) == {"M&M.NS", "ITC.NS"}
    assert held["M&M.NS"]["cost_basis"] == 2800 and round(held["M&M.NS"]["weight"], 2) == 0.75  # 30k of 40k

    added = await client.post("/api/v1/watchlist/", json={"ticker": "M&M"}, headers=headers)
    assert added.status_code in (200, 201) and [i["ticker"] for i in added.json()["items"]] == ["M&M.NS"]


def test_misspelt_names_find_the_closest_company():
    from app.services.stock_lookup import close_name_matches

    listings = [("EXLX.NS", "Example Elxsi Limited"), ("EXLX.BO", "Example Elxsi Ltd"), ("OTHER.NS", "Other Labs Limited")]
    assert close_name_matches("example elexi", listings, 5) == ["EXLX.NS", "EXLX.BO"]
    assert close_name_matches("nothing like it", listings, 5) == []


@pytest.mark.asyncio
async def test_search_falls_back_to_close_names_when_nothing_contains_the_text(client, db_session):
    db_session.add(Stock(ticker="EXLX.NS", name="Example Elxsi Ltd"))
    db_session.add_all([
        ListedSecurity(ticker="EXLX.NS", name="Example Elxsi Limited", exchange="NSE"),
        ListedSecurity(ticker="OTHER.NS", name="Other Labs Limited", exchange="NSE"),
    ])
    await db_session.commit()
    headers = await _headers(client)

    page = (await client.get("/api/v1/stocks/search?query=example elexi", headers=headers)).json()
    assert [s["ticker"] for s in page["stocks"]] == ["EXLX.NS"] and page["stocks"][0]["tracked"]
    assert (await client.get("/api/v1/stocks/search?query=zzqqxx", headers=headers)).json()["total_count"] == 0


@pytest.mark.asyncio
async def test_verdict_says_what_it_means_given_what_you_already_own(client, db_session):
    from sqlalchemy import select

    from app.core.clock import utcnow
    from app.models.portfolio import Portfolio, PortfolioPosition
    from app.models.user import User

    fresh = {"sector": "Technology", "research_score": 90.0, "risk_score": 50.0, "price": 100.0, "previous_close": 100.0,
             "price_updated_at": utcnow()}
    db_session.add_all([Stock(ticker="MINE.NS", name="Mine Ltd", **fresh), Stock(ticker="NEW.NS", name="New Ltd", **fresh)])
    user = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    pf = Portfolio(user_id=user.id, name="Main")
    pf.positions.append(PortfolioPosition(ticker="MINE.NS", weight=1.0, shares=10, cost_basis=90))
    db_session.add(pf)
    await db_session.commit()
    headers = await _headers(client)

    mine = (await client.get("/api/v1/recommendations/MINE.NS/verdict", headers=headers)).json()
    assert mine["verdict"] == "Buy"
    assert mine["you"] | {"note": ""} == {"action": "Keep, don't add", "note": "", "held": True, "stock_pct": 100.0,
                                          "sector": "Technology", "sector_pct": 100.0, "max_stock": 20.0, "max_sector": 35.0}
    other = (await client.get("/api/v1/recommendations/NEW.NS/verdict", headers=headers)).json()
    assert (other["you"]["action"], other["you"]["held"]) == ("Crowded sector", False)

    ideas = (await client.get("/api/v1/recommendations/", headers=headers)).json()["recommendations"]
    by = {r["ticker"]: r for r in ideas}
    assert by["MINE.NS"]["verdict"] == "Buy" and by["MINE.NS"]["you"]["held"] is True
    assert by["NEW.NS"]["you"]["action"] == "Crowded sector"

    db_session.add(Stock(ticker="WEAK.NS", name="Weak Ltd", **{**fresh, "research_score": 30.0}))  # bearish: Avoid
    await db_session.commit()
    ideas = (await client.get("/api/v1/recommendations/", headers=headers)).json()["recommendations"]
    assert "WEAK.NS" not in {r["ticker"] for r in ideas}  # the stock page would call it Avoid: not an idea
    assert [r["rank"] for r in ideas] == list(range(1, len(ideas) + 1))


@pytest.mark.asyncio
async def test_a_restart_refreshes_when_the_lists_turn_a_day_old_not_a_day_later(monkeypatch):
    import asyncio
    from datetime import timedelta

    from app.core import database
    from app.core.clock import utcnow

    class Result:
        def scalar(self):
            return utcnow() - timedelta(hours=23)

    class Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def execute(self, *a, **k):
            return Result()

    async def exclusive(lock_id, job):
        await job()
        return True

    waits = []

    async def sleep(seconds):
        waits.append(seconds)
        raise asyncio.CancelledError

    monkeypatch.setattr(database, "AsyncSessionLocal", Session)
    monkeypatch.setattr(database, "run_exclusive", exclusive)
    monkeypatch.setattr(stock_directory, "sleep_wall", sleep)
    with pytest.raises(asyncio.CancelledError):
        await stock_directory.run_periodic_directory_refresh()
    assert 3500 < waits[0] <= 3600  # the hour left of the day, not 24 more hours
