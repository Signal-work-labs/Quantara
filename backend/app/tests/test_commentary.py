"""Rule-written commentary: each line compares a figure with its sector median, and close calls say nothing."""

import pytest

from app.models.stock import Stock
from app.services.commentary import Peers, commentary, peer_medians


def _stock(**kw) -> Stock:
    return Stock(ticker="X.NS", name="X", sector="Industrials", **kw)


MEDIANS = Peers("Industrials", "sector", {"pe_ratio": 30.0, "roe_pct": 12.0, "revenue_cagr_3y_pct": 10.0, "profit_margin_pct": 8.0,
                                         "dividend_yield_pct": 0.7})


def test_lines_compare_with_the_sector_and_say_which_way():
    lines = commentary(_stock(revenue_cagr_3y_pct=6.0, profit_cagr_3y_pct=12.0, roe_pct=20.0, pe_ratio=18.0,
                              debt_to_equity=2.0, promoter_change_pp=-1.5, promoter_pct=50.0, dividend_yield_pct=3.0), MEDIANS)
    got = {line.title: (line.mood, line.message) for line in lines}
    assert got["Slower revenue growth than Industrials peers"] == (
        "negative", "Revenue grew 6.0% a year over 3 years, against a median of 10.0% in Industrials.")
    assert got["Profit growing faster than revenue"][0] == "positive"
    assert got["Higher return on equity than Industrials peers"][0] == "positive"
    assert got["Cheaper than Industrials peers"] == ("positive", "P/E of 18.0 against a median of 30.0 in Industrials: 40% below.")
    assert got["Heavy borrowing"][0] == "negative"
    assert got["Promoters cut their stake"][1] == "Promoter holding fell 1.5 points in the last quarter, to 50.0%."
    assert got["High dividend yield"][0] == "positive"


def test_close_calls_missing_figures_and_lenders_debt_say_nothing():
    assert commentary(_stock(roe_pct=13.0, pe_ratio=33.0, profit_margin_pct=9.0, promoter_change_pp=0.4), MEDIANS) == []
    assert commentary(_stock(roe_pct=25.0), None) == []
    bank = Stock(ticker="B.NS", name="B", sector="Financials", debt_to_equity=8.0)
    assert commentary(bank, MEDIANS) == []


def test_a_loss_is_said_once_p_e_is_missing():
    assert [line.title for line in commentary(_stock(pe_ratio=None, profit_margin_pct=-4.0), None)] == ["Loss-making"]


async def test_peers_are_the_industry_when_big_enough_else_the_sector_and_never_tiny(db_session):
    big = 1e10  # ₹1,000 Cr
    for i in range(5):  # the industry: five companies of size
        db_session.add(Stock(ticker=f"T{i}.NS", name=f"T{i}", sector="Energy", industry="Oil Refining", market_cap=big,
                             roe_pct=10.0 + i, pe_ratio=-5.0 if i == 0 else 20.0))
    for i in range(5):  # more of the sector, a different industry
        db_session.add(Stock(ticker=f"G{i}.NS", name=f"G{i}", sector="Energy", industry="Gas", market_cap=big, roe_pct=30.0))
    db_session.add_all([Stock(ticker="SME.NS", name="SME", sector="Energy", industry="Gas", market_cap=1e8, roe_pct=-50.0),
                        Stock(ticker="US1", name="US1", sector="Energy", industry="Gas", market_cap=big, roe_pct=90.0)])
    me = Stock(ticker="ME.NS", name="Me", sector="Energy", industry="Oil Refining", roe_pct=30.0)
    other = Stock(ticker="ME2.NS", name="Me2", sector="Energy", industry="Coal", roe_pct=30.0)
    db_session.add_all([me, other])
    await db_session.flush()
    assert await peer_medians(db_session, me) == Peers("Oil Refining", "industry", {"roe_pct": 12.0})  # 4 positive P/Es: none
    # Coal has no peers: the whole sector, 10 to 14 and five 30s; the ₹10 Cr one (-50) or the US one (90) would move it
    assert await peer_medians(db_session, other) == Peers("Energy", "sector", {"roe_pct": 22.0})
    lines = commentary(me, await peer_medians(db_session, me))
    assert [(line.title, line.message) for line in lines] == [
        ("Higher return on equity than Oil Refining peers",
         "It earns 30.0% a year on shareholders' money, against a median of 12.0% in Oil Refining.")]


@pytest.mark.asyncio
async def test_peer_table_puts_the_stock_first_then_the_largest_peers(client, db_session):
    for i in range(10):
        db_session.add(Stock(ticker=f"P{i}.NS", name=f"Peer {i}", sector="Technology", industry="IT Services",
                             market_cap=1e10 * (i + 1), roe_pct=10.0 + i))
    db_session.add(Stock(ticker="ME.NS", name="Me", sector="Technology", industry="IT Services", market_cap=6e9, roe_pct=40.0))
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    body = (await client.get("/api/v1/stocks/me.ns/peers", headers=headers)).json()
    assert (body["group"], body["kind"], body["total"]) == ("IT Services", "industry", 10)
    assert [r["ticker"] for r in body["rows"]] == ["ME.NS", *(f"P{i}.NS" for i in range(9, 1, -1))]
    assert body["medians"] == {"roe_pct": 14.5}  # over all ten peers, not just the eight shown
    assert (await client.get("/api/v1/stocks/AAPL/peers", headers=headers)).status_code == 404
