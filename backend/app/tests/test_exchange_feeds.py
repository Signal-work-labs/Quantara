"""NSE's and BSE's RSS feeds as the fallback for filings, earnings calls and events (NSE's API blocks cloud servers)."""

from datetime import date, datetime

import pytest

from app.core.clock import utcnow
from app.models.exchange_filing import ExchangeFiling
from app.models.listed_security import ListedSecurity
from app.models.stock import Stock
from app.services import concalls as concalls_service
from app.services import exchange_feeds, nse_market
from app.services.exchange_feeds import normalize_name, parse_feed

# Shapes copied from the live feeds (company names made up)
BSE = """<rss><channel>
<item><title>Example Labs Ltd (544606)</title><link>https://www.bseindia.com/xml-data/corpfiling/AttachLive/a.pdf</link><scripcode>544606</scripcode><description>Transcript of the earnings conference call for Q2 FY27</description><pubDate>04-Dec-2026 00:24:36</pubDate></item>
<item><title>Example Nifty ETF (544196)</title><link>https://www.bseindia.com/x/b.pdf</link><scripcode>544196</scripcode><description>NAV as of 03-12-2026</description><pubDate>04-Dec-2026 00:45:45</pubDate></item>
<item><title>Union Liquid Fund Monthly IDCW Reinvestment (149001)</title><link>https://www.bseindia.com/x/d.pdf</link><scripcode>149001</scripcode><description>Record date for IDCW</description><pubDate>04-Dec-2026 00:20:10</pubDate></item>
<item><title>Other Co Ltd (500001)</title><link>https://www.bseindia.com/x/c.pdf</link><scripcode>500001</scripcode><description>Outcome of Board Meeting - Financial Results</description><pubDate>03-Dec-2026 18:10:00</pubDate></item>
</channel></rss>"""
NSE_ACTIONS = """<rss><channel>
<item><title>Example Labs Limited - Ex-Date: 10-Dec-2026</title><link>https://www.nseindia.com/companies-listing/corporate-filings-actions</link><description>SERIES:EQ |PURPOSE:FACE VALUE SPLIT (SUB-DIVISION) - FROM RS 10/- PER SHARE TO RE 1/- PER SHARE |FACE VALUE:10 |RECORD DATE:10-Dec-2026</description><pubDate>03-Dec-2026 06:12:02</pubDate></item>
<item><title>Old Co Limited - Ex-Date: 01-Nov-2026</title><link>https://www.nseindia.com/companies-listing/corporate-filings-actions</link><description>SERIES:EQ |PURPOSE:INTERIM DIVIDEND - RE 1 PER SHARE</description><pubDate>20-Oct-2026 06:12:02</pubDate></item>
</channel></rss>"""


def test_names_match_across_exchanges():
    assert normalize_name("Example Labs Limited") == normalize_name("Example Labs Ltd") == "example labs"
    assert normalize_name("M&M Financial Services Ltd.") == "m and m financial services"


def test_parse_feed_reads_bse_codes_and_drops_nav_notices():
    rows = parse_feed("bse", "announcements", BSE)
    assert [r["company"] for r in rows] == ["Example Labs Ltd", "Other Co Ltd"]  # fund notices are dropped
    assert rows[0]["scrip"] == "544606" and rows[0]["published_at"] == datetime(2026, 12, 4, 0, 24, 36)


def test_parse_feed_keeps_the_ex_date_from_the_title():
    rows = parse_feed("nse", "corporate_actions", NSE_ACTIONS)
    assert rows[0]["company"] == "Example Labs Limited" and "Ex-Date: 10-Dec-2026" in rows[0]["subject"]


async def _store(db, source, feed, xml):
    for r in parse_feed(source, feed, xml):
        db.add(ExchangeFiling(**r, ticker="EXLABS.NS" if r["company"].startswith("Example Labs") else None, fetched_at=utcnow()))
    await db.commit()


@pytest.mark.asyncio
async def test_kept_feeds_answer_filings_calls_and_actions(db_session):
    await _store(db_session, "bse", "announcements", BSE)
    await _store(db_session, "nse", "corporate_actions", NSE_ACTIONS)
    today = date(2026, 12, 4)

    filed = await exchange_feeds.filings(db_session, 2, today)
    assert [f["ticker"] for f in filed] == ["EXLABS.NS", "500001.BO"]  # unmatched names fall back to the BSE code
    assert filed[1]["category"] == "Financial Results" and filed[0]["pdf_url"].endswith("a.pdf")

    calls = await exchange_feeds.concalls(db_session, 7, today)
    assert [(c["ticker"], c["kind"]) for c in calls] == [("EXLABS.NS", "transcript")]

    actions = await exchange_feeds.corporate_actions(db_session, today)
    assert [(a["ticker"], a["kind"], a["ex_date"], a["record_date"]) for a in actions] == [
        ("EXLABS.NS", "Split", "2026-12-10", "2026-12-10")]  # past ex-dates are left out


@pytest.mark.asyncio
async def test_upcoming_results_prefer_announced_meetings_over_yahoos_estimate(db_session):
    db_session.add_all([
        Stock(ticker="EXLABS.NS", name="Example Labs", next_results_date=date(2027, 1, 20)),
        Stock(ticker="OTHER.NS", name="Other Co", next_results_date=date(2027, 1, 11)),
        Stock(ticker="PAST.NS", name="Past Co", next_results_date=date(2026, 11, 1)),
        ExchangeFiling(source="nse", feed="board_meetings", link="https://x/bm", company="Example Labs Limited", ticker="EXLABS.NS",
                       subject="Example Labs Limited - Meeting Date: 15-Jan-2027 | PURPOSE:FINANCIAL RESULTS",
                       published_at=datetime(2026, 12, 3), fetched_at=utcnow()),
    ])
    await db_session.commit()
    rows = await exchange_feeds.upcoming_results(db_session, date(2026, 12, 4))
    assert [(r["ticker"], r["date"]) for r in rows] == [("OTHER.NS", "2027-01-11"), ("EXLABS.NS", "2027-01-15")]
    assert rows[0]["detail"] == "Expected date (from Yahoo)" and "RESULTS" in rows[1]["detail"]


@pytest.mark.asyncio
async def test_pages_fall_back_to_the_kept_feeds_when_nse_refuses(client, db_session, monkeypatch):
    db_session.add(ListedSecurity(ticker="EXLABS.NS", name="Example Labs Limited", exchange="NSE"))
    await db_session.commit()
    await _store(db_session, "bse", "announcements", BSE)
    from sqlalchemy import update
    await db_session.execute(update(ExchangeFiling).values(published_at=utcnow()))  # the fixture's dates age out
    await db_session.commit()

    async def refused(path, ttl=0):
        return None

    monkeypatch.setattr(nse_market, "nse_json", refused)
    monkeypatch.setattr(concalls_service.nse_market, "nse_json", refused)

    async def no_ipos(today):
        return None

    from app.services import ipo_feeds
    monkeypatch.setattr(ipo_feeds, "ipos", no_ipos)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    filings = await client.get("/api/v1/market/filings?days=7", headers=headers)
    assert filings.status_code == 200 and {f["ticker"] for f in filings.json()} == {"EXLABS.NS", "500001.BO"}
    calls = await client.get("/api/v1/market/concalls?days=30", headers=headers)
    assert [c["kind"] for c in calls.json()] == ["transcript"]
    events = (await client.get("/api/v1/market/events", headers=headers)).json()
    assert isinstance(events["earnings"], list) and isinstance(events["corporate_actions"], list)


SEBI_PAGE = """<table><tr><th>Date</th><th>Title</th></tr>
<tr> <td>Dec 02, 2026</td> <td><a href="https://www.sebi.gov.in/filings/public-issues/dec-2026/example-forgings-limited-rhp_1.html" target="_blank" title="Example Forgings Limited – RHP <br><a href= 'x'>Example Forgings Limited – Abridged Prospectus</a>">Example Forgings Limited – RHP</a></td></tr>
<tr> <td>Nov 30, 2026</td> <td><a href="https://www.sebi.gov.in/filings/public-issues/nov-2026/example-transformers-india-limited-rhp_106002.html" target="_blank" title="EXAMPLE TRANSFORMERS (INDIA) LIMITED - RHP <br>">x</a></td></tr>
<tr> <td>Sep 01, 2026</td> <td><a href="https://www.sebi.gov.in/filings/public-issues/sep-2026/old-co-limited-rhp_3.html" target="_blank" title="Old Co Limited - RHP">x</a></td></tr>
</table>"""
EQUITY_L = """SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE
EXTRANS,Example Transformers (India) Limited,EQ,03-DEC-2026,10,1,INE000A01011,10
NEWCO,New Co Limited,EQ,05-NOV-2026,10,1,INE000A01012,10
NEWCO-RE,New Co Limited-RE,RE,02-DEC-2026,10,1,INE000A01014,10
OLDCO,Old Listed Limited,EQ,06-OCT-2008,5,1,INE000A01013,5
"""


@pytest.mark.asyncio
async def test_ipos_come_from_sebi_prospectuses_and_nse_listing_dates(monkeypatch):
    from app.services import ipo_feeds

    async def text(client, url):
        return SEBI_PAGE if "sebi" in url else EQUITY_L

    monkeypatch.setattr(ipo_feeds, "_text", text)
    rows = await ipo_feeds.ipos(date(2026, 12, 4))
    # Upcoming first; a company that has since listed shows once, as listed; old filings and listings are left out
    assert [(r["company"], r["status"]) for r in rows] == [
        ("Example Forgings Limited", "Prospectus filed 02 Dec"),
        ("Example Transformers (India) Limited", "New listing"), ("New Co Limited", "New listing")]
    assert rows[0]["document_url"].endswith("rhp_1.html") and rows[0]["symbol"] is None
    assert rows[1]["symbol"] == "EXTRANS" and rows[1]["listing_date"] == "2026-12-03"
    assert rows[1]["filing_id"] == "106002" and rows[2]["filing_id"] is None  # a new listing links to its prospectus
    assert not any(r["analysable"] for r in rows)


@pytest.mark.asyncio
async def test_new_filings_on_held_or_watched_stocks_are_summarised_and_sent_to_slack(db_session, monkeypatch):
    from sqlalchemy import select

    from app.core.config import settings
    from app.models.portfolio import Portfolio, PortfolioPosition
    from app.models.user import User
    from app.models.watchlist import WatchlistItem
    from app.services import filing_summary

    user = (await db_session.execute(select(User))).scalars().first()
    db_session.add_all([Stock(ticker="EXLABS.NS", name="Example Labs"), Stock(ticker="500001.BO", name="Other Co")])
    await db_session.flush()
    pf = Portfolio(user_id=user.id, name="Main")
    pf.positions.append(PortfolioPosition(ticker="EXLABS.NS", weight=1.0, shares=1, cost_basis=10))
    db_session.add_all([pf, WatchlistItem(user_id=user.id, ticker="500001.BO"), WatchlistItem(user_id=user.id, ticker="EXLABS.NS")])
    await db_session.commit()

    now = utcnow()
    new = [
        ExchangeFiling(source="bse", feed="announcements", link="https://example.com/a.pdf", company="Example Labs Ltd",
                       ticker="EXLABS.NS", subject="Press release", published_at=now),
        ExchangeFiling(source="bse", feed="announcements", link="https://example.com/b.pdf", company="Other Co Ltd",
                       scrip="500001", subject="Outcome of Board Meeting", published_at=now),
        ExchangeFiling(source="bse", feed="announcements", link="https://example.com/c.pdf", company="Example Labs Ltd",
                       ticker="EXLABS.NS", subject="Old news", published_at=datetime(2020, 1, 1)),  # not news any more
        ExchangeFiling(source="bse", feed="announcements", link="https://example.com/d.pdf", company="Nobody's Ltd",
                       ticker="NOBODY.NS", subject="Press release", published_at=now),  # nobody holds it
    ]
    db_session.add_all(new)
    await db_session.commit()
    summarised: list[str] = []

    async def fake_summary(link, subject):
        summarised.append(link)
        if link.endswith("b.pdf"):
            return None  # PDF unreadable: the subject stands in
        return {"ai_headline": "Example Labs extends a partnership", "ai_hook": "A multi-year renewal",
                "ai_category": "Partnership/JV", "ai_sentiment": "Positive", "ai_summary": "The partnership continues."}

    sent: list[tuple[str, int]] = []

    async def fake_slack(text, user_id=None):
        sent.append((text, user_id))
        return True

    monkeypatch.setattr(filing_summary, "summarize_filing", fake_summary)
    monkeypatch.setattr("app.services.notify.notify_slack", fake_slack)
    monkeypatch.setattr(settings, "slack_bot_token", None)
    assert await exchange_feeds.alert_new_filings(db_session, new) == 0  # Slack not set up: summaries still made
    assert sorted(summarised) == ["https://example.com/a.pdf", "https://example.com/b.pdf"]
    assert new[0].ai_headline == "Example Labs extends a partnership"

    monkeypatch.setattr(settings, "slack_bot_token", "x")
    monkeypatch.setattr(settings, "slack_users", f"UEXAMPLE:{user.id}")
    assert await exchange_feeds.alert_new_filings(db_session, new) == 1
    assert len(summarised) == 3  # the summarised one isn't asked for again; the failed one is retried
    [(text, uid)] = sent
    assert uid == user.id
    assert "*Exchange filing · Example Labs Ltd · Partnership/JV*" in text and "In your portfolio" in text  # held beats watched
    assert "📌 A multi-year renewal" in text and "Sentiment: 🟢 Positive" in text and "The partnership continues." in text
    assert "Other Co Ltd · Board Meeting*" in text and "On your watchlist" in text and "Outcome of Board Meeting" in text
    assert "Old news" not in text and "Nobody" not in text and "<https://example.com/a.pdf|Filing>" in text

    page = await exchange_feeds.filings(db_session, 1, now.date())
    labs = next(f for f in page if f["ticker"] == "EXLABS.NS")
    assert labs["headline"] == "Example Labs extends a partnership" and labs["category"] == "Partnership/JV"
    assert labs["hook"] == "A multi-year renewal" and labs["sentiment"] == "Positive"


def test_filed_time_reads_like_a_person_would_say_it():
    now = datetime(2026, 12, 10, 15, 0)
    assert exchange_feeds._filed(datetime(2026, 12, 10, 14, 59), now) == "Filed just now"
    assert exchange_feeds._filed(datetime(2026, 12, 10, 14, 20), now) == "Filed 40 min ago"
    assert exchange_feeds._filed(datetime(2026, 12, 10, 9, 5), now) == "Filed 10 Dec, 09:05"

@pytest.mark.asyncio
async def test_poll_saves_summaries_of_new_filings_on_held_stocks(db_session, monkeypatch):
    import httpx
    from sqlalchemy import select

    from app.models.user import User
    from app.models.watchlist import WatchlistItem
    from app.services import filing_summary

    today = utcnow().strftime("%d-%b-%Y %H:%M:%S")
    xml = BSE.replace("04-Dec-2026 00:24:36", today)
    user = (await db_session.execute(select(User))).scalars().first()
    db_session.add_all([ListedSecurity(ticker="EXLABS.NS", name="Example Labs Limited", exchange="NSE"),
                        Stock(ticker="EXLABS.NS", name="Example Labs")])
    await db_session.flush()
    db_session.add(WatchlistItem(user_id=user.id, ticker="EXLABS.NS"))
    await db_session.commit()

    async def fake_summary(link, subject):
        return {"ai_headline": "Example Labs files its call transcript", "ai_hook": None, "ai_category": "Investor Meet",
                "ai_sentiment": "Neutral", "ai_summary": None}

    class Client:
        async def get(self, url):
            return httpx.Response(200, text=xml if "bseindia" in url else "<rss></rss>", request=httpx.Request("GET", url))

    monkeypatch.setattr(filing_summary, "summarize_filing", fake_summary)
    assert await exchange_feeds.poll_feeds(db_session, Client()) == 2
    db_session.expire_all()
    saved = (await db_session.execute(select(ExchangeFiling).where(ExchangeFiling.ticker == "EXLABS.NS"))).scalar_one()
    assert saved.ai_headline == "Example Labs files its call transcript" and saved.ai_category == "Investor Meet"


async def test_any_filing_can_be_summarised_on_request_once(client, db_session, monkeypatch):
    from app.services import filing_summary

    await _store(db_session, "bse", "announcements", BSE)
    other = next(f for f in (await exchange_feeds._recent(db_session, ("announcements",), datetime(2026, 1, 1))) if f.company == "Other Co Ltd")
    calls = []

    async def fake_summary(link, subject):
        calls.append(link)
        return None if len(calls) == 1 else {"ai_headline": "Other Co posts its results", "ai_hook": "Profit up 12%",
                                             "ai_category": "Financial Results", "ai_sentiment": "Positive", "ai_summary": "…"}

    monkeypatch.setattr(filing_summary, "summarize_filing", fake_summary)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    url = f"/api/v1/market/filings/{other.id}/summary"

    assert (await client.post(url, headers=headers)).status_code == 422  # the PDF couldn't be read
    done = await client.post(url, headers=headers)
    assert done.status_code == 200 and done.json()["headline"] == "Other Co posts its results"
    assert done.json()["category"] == "Financial Results" and done.json()["id"] == other.id
    assert (await client.post(url, headers=headers)).json()["hook"] == "Profit up 12%"
    assert len(calls) == 2  # the saved summary is reused
    assert (await client.post("/api/v1/market/filings/999999/summary", headers=headers)).status_code == 404
    assert (await client.post(url)).status_code == 401
