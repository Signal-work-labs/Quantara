"""Rule-written commentary: each line compares a figure with its sector median, and close calls say nothing."""

from app.models.stock import Stock
from app.services.commentary import commentary, sector_medians


def _stock(**kw) -> Stock:
    return Stock(ticker="X.NS", name="X", sector="Industrials", **kw)


MEDIANS = {"pe_ratio": 30.0, "roe_pct": 12.0, "revenue_cagr_3y_pct": 10.0, "profit_margin_pct": 8.0, "dividend_yield_pct": 0.7}


def test_lines_compare_with_the_sector_and_say_which_way():
    lines = commentary(_stock(revenue_cagr_3y_pct=6.0, profit_cagr_3y_pct=12.0, roe_pct=20.0, pe_ratio=18.0,
                              debt_to_equity=2.0, promoter_change_pp=-1.5, promoter_pct=50.0, dividend_yield_pct=3.0), MEDIANS)
    got = {line.title: (line.mood, line.message) for line in lines}
    assert got["Slower revenue growth than its sector"] == (
        "negative", "Revenue grew 6.0% a year over 3 years, against a median of 10.0% in Industrials.")
    assert got["Profit growing faster than revenue"][0] == "positive"
    assert got["Higher return on equity than its sector"][0] == "positive"
    assert got["Cheaper than its sector"] == ("positive", "P/E of 18.0 against a median of 30.0 in Industrials: 40% below.")
    assert got["Heavy borrowing"][0] == "negative"
    assert got["Promoters cut their stake"][1] == "Promoter holding fell 1.5 points in the last quarter, to 50.0%."
    assert got["High dividend yield"][0] == "positive"


def test_close_calls_missing_figures_and_lenders_debt_say_nothing():
    assert commentary(_stock(roe_pct=13.0, pe_ratio=33.0, profit_margin_pct=9.0, promoter_change_pp=0.4), MEDIANS) == []
    assert commentary(_stock(roe_pct=25.0), {}) == []
    bank = Stock(ticker="B.NS", name="B", sector="Financials", debt_to_equity=8.0)
    assert commentary(bank, MEDIANS) == []


def test_a_loss_is_said_once_p_e_is_missing():
    assert [line.title for line in commentary(_stock(pe_ratio=None, profit_margin_pct=-4.0), {})] == ["Loss-making"]


async def test_sector_medians_need_enough_peers_in_the_same_market(db_session):
    for i in range(5):
        db_session.add(Stock(ticker=f"P{i}.NS", name=f"P{i}", sector="Energy", roe_pct=10.0 + i, pe_ratio=-5.0 if i == 0 else 20.0))
    db_session.add(Stock(ticker="US1", name="US1", sector="Energy", roe_pct=90.0))
    me = Stock(ticker="ME.NS", name="Me", sector="Energy", roe_pct=30.0)
    db_session.add(me)
    await db_session.flush()
    medians = await sector_medians(db_session, me)
    assert medians == {"roe_pct": 12.0}  # P/E: only 4 positive values; the US stock is left out
