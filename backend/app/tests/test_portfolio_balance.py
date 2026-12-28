"""Balance check and rebalancing plan against the user's target mix."""

from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.core.clock import utcnow
from app.models.stock import Stock
from app.models.user import User
from app.services import price_service, stock_lookup
from app.services.portfolio_balance import (
    FundLine,
    Target,
    TrackRecord,
    asset_class,
    balance_flags,
    glide,
    rebalance_plan,
    sip_plan,
    split,
    stance,
    stock_fit,
    trim_to,
)

MODERATE = Target.load(None, "Moderate")  # 70 / 20 / 5 / 5


def h(ticker, value, sector="Example sector", kind="stock", name=None, currency="INR", pnl=0.0):
    return SimpleNamespace(kind=kind, ticker=ticker, name=name or ticker, sector=sector, currency=currency,
                           market_value=value, unrealized_pnl=pnl)


def test_asset_class_matches_whole_words_only():
    assert asset_class(h("X.NS", 1, name="Bondway Engineering Ltd")) == "equity"
    assert asset_class(h("1", 1, kind="fund", sector="Debt Scheme - Corporate Bond Fund")) == "debt"
    assert asset_class(h("2", 1, kind="fund", sector="Debt Scheme - Liquid Fund")) == "cash"
    assert asset_class(h("G.NS", 1, sector="ETF", name="Example Gold ETF")) == "gold"
    assert asset_class(h("3", 1, kind="fund", name="Example Gold Mining Equity Fund")) == "equity"


def test_target_defaults_from_the_risk_profile_until_saved():
    assert (MODERATE.equity, MODERATE.is_default) == (70.0, True)
    assert Target.load(None, None).equity == 70.0  # no profile: moderate
    saved = Target.load({"equity": 60, "debt": 30, "cash": 5, "gold": 5, "max_stock": 15, "max_sector": 30}, "Moderate")
    assert (saved.equity, saved.max_stock, saved.is_default) == (60.0, 15.0, False)


def test_a_short_horizon_makes_the_default_one_step_more_cautious():
    short = Target.load(None, "Aggressive", horizon_months=12)
    assert (short.equity, short.is_default) == (70.0, True)  # the Moderate mix
    assert "within 12 months" in (short.basis or "")
    assert Target.load(None, "Conservative", 6).equity == 50.0  # already the most cautious
    assert Target.load(None, "Aggressive", 60).equity == 85.0
    saved = {"equity": 90, "debt": 10, "cash": 0, "gold": 0, "max_stock": 20, "max_sector": 35}
    assert Target.load(saved, "Aggressive", 12).equity == 90.0  # a saved target is never changed


def test_trim_brings_the_holding_to_the_cap_of_what_remains():
    sold = trim_to(500, 1000, 20)  # 50% of 1000
    assert round((500 - sold) / (1000 - sold), 6) == 0.2
    assert trim_to(100, 1000, 20) == 0


def test_flags_a_big_company_and_sector_but_not_a_big_fund_or_etf():
    holdings = [
        h("BIG.NS", 500, sector="Banks"), h("B2.NS", 100, sector="Banks"), h("C.NS", 100, sector="Energy"),
        h("ETF.NS", 150, sector="ETF"), h("123", 150, kind="fund", sector="Equity Scheme - Flexi Cap Fund"),
    ]
    flags, mix = balance_flags(holdings, {}, {}, Target(100, 0, 0, 0))
    assert [(f.kind, f.ticker) for f in flags] == [("stock", "BIG.NS"), ("sector", None)]
    assert flags[0].title == "BIG.NS is 50% of this portfolio" and flags[0].amount == 375.0
    assert flags[1].title == "Banks is 60% of this portfolio"
    assert mix == {"INR": {"equity": 100}}


def test_limits_come_from_the_target():
    holdings = [h("A.NS", 300, sector="S1"), h("B.NS", 700, kind="fund", sector="Equity Scheme")]
    assert not balance_flags(holdings, {}, {}, Target(100, 0, 0, 0, max_stock=40))[0]
    assert [f.kind for f in balance_flags(holdings, {}, {}, Target(100, 0, 0, 0, max_stock=25))[0]] == ["stock"]


def test_mix_flag_names_the_biggest_drift_from_target():
    holdings = [h(f"E{i}.NS", 150, sector=f"S{i}") for i in range(6)]
    holdings.append(h("9", 100, kind="fund", sector="Debt Scheme - Gilt Fund"))
    flags, mix = balance_flags(holdings, {}, {}, MODERATE)
    assert mix["INR"] == {"equity": 90, "debt": 10}
    [flag] = [f for f in flags if f.kind == "mix"]
    assert flag.title == "Equity is 90%; your target is 70%"
    assert "debt 10% vs 20%" in flag.detail
    assert not [f for f in balance_flags(holdings, {}, {}, Target(90, 10, 0, 0))[0] if f.kind == "mix"]


def test_avoid_ratings_and_stocks_held_elsewhere_are_flagged_per_currency():
    holdings = [h(f"S{i}", 100, sector=f"Sector {i}") for i in range(6)] + [h("US1", 50, currency="USD", sector="Tech")]
    flags, mix = balance_flags(holdings, {"S1": "Avoid", "S2": "Hold"}, {"S3": ["Other"]}, Target(100, 0, 0, 0))
    assert [(f.kind, f.ticker) for f in flags if f.currency == "INR"] == [("verdict", "S1"), ("elsewhere", "S3")]
    assert any(f.title == "S3 is also in Other" for f in flags)
    assert [f.kind for f in flags if f.currency == "USD"] == ["stock", "sector"]  # one stock is 100% of the dollars
    assert set(mix) == {"INR", "USD"}


def test_plan_sells_avoid_then_losses_then_smallest_gains_and_adds_to_what_is_short():
    holdings = [
        h("WIN.NS", 300, pnl=150), h("SMALL.NS", 300, pnl=10), h("LOSS.NS", 200, pnl=-50), h("BAD.NS", 100, pnl=40),
        h("7", 100, kind="fund", sector="Debt Scheme - Gilt Fund"),
    ]  # 900 equity of 1000; target 50/50 means 400 equity out
    plan = rebalance_plan(holdings, Target(50, 50, 0, 0, max_stock=100), {"BAD.NS": "Avoid"})
    sells = [(t.ticker, t.amount, t.reason) for t in plan if t.action == "sell"]
    assert sells == [
        ("BAD.NS", 100, "rated Avoid"),
        ("LOSS.NS", 200, "at a loss, so no tax and it offsets gains"),
        ("SMALL.NS", 100, "smallest gain in this class"),
    ]
    assert [t.gain for t in plan if t.action == "sell"] == [40, -50, 3]
    assert [(t.asset_class, t.amount) for t in plan if t.action == "add"] == [("debt", 400)]


def test_new_money_goes_in_first_so_small_drifts_need_no_selling():
    holdings = [h("A.NS", 740, pnl=100), h("7", 160, kind="fund", sector="Debt Scheme - Gilt Fund"),
                h("8", 50, kind="fund", sector="Debt Scheme - Liquid Fund"), h("G.NS", 50, sector="ETF", name="Gold ETF")]
    # 74 / 16 / 5 / 5 against 70 / 20 / 5 / 5: within the drift, so nothing is sold
    assert rebalance_plan(holdings, MODERATE, {}) == []
    # Total 1,100: equity wants 770 (has 740), debt 220 (160), cash and gold 55 each (50)
    plan = rebalance_plan(holdings, MODERATE, {}, new_money=100)
    assert [(t.action, t.asset_class, t.amount) for t in plan] == [
        ("add", "equity", 30), ("add", "debt", 60), ("add", "cash", 5), ("add", "gold", 5)]


def test_a_company_over_its_limit_is_sold_before_losses():
    holdings = [h("HUGE.NS", 600, pnl=300), h("LOSS.NS", 400, pnl=-100)]
    plan = rebalance_plan(holdings, Target(60, 40, 0, 0, max_stock=40), {})
    assert [(t.ticker, t.reason) for t in plan if t.action == "sell"] == [("HUGE.NS", "over your company limit")]


@pytest.mark.asyncio
async def test_target_mix_defaults_saves_validates_and_resets(client: AsyncClient):
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    first = (await client.get("/api/v1/portfolio/target-mix", headers=headers)).json()
    assert first["is_default"] is True and first["equity"] + first["debt"] + first["cash"] + first["gold"] == 100

    mine = {"equity": 60, "debt": 30, "cash": 5, "gold": 5, "max_stock": 15, "max_sector": 30}
    saved = await client.put("/api/v1/portfolio/target-mix", headers=headers, json=mine)
    assert saved.status_code == 200 and saved.json()["is_default"] is False
    assert (await client.get("/api/v1/portfolio/target-mix", headers=headers)).json() == {**mine, "is_default": False, "basis": None}

    bad = await client.put("/api/v1/portfolio/target-mix", headers=headers, json={**mine, "equity": 70})
    assert bad.status_code == 422 and "add up to 100" in bad.text

    reset = (await client.delete("/api/v1/portfolio/target-mix", headers=headers)).json()
    assert reset["is_default"] is True
    assert (await client.get("/api/v1/portfolio/target-mix")).status_code in (401, 403)


@pytest.mark.asyncio
async def test_balance_endpoint_flags_concentration_and_plans_against_the_target(client: AsyncClient, db_session, monkeypatch):
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    monkeypatch.setattr(stock_lookup, "last_close", lambda t: None)
    now = utcnow()
    db_session.add_all([
        Stock(ticker="AAA.NS", name="Example A", sector="Banks", price=100.0, price_updated_at=now),
        Stock(ticker="BBB.NS", name="Example B", sector="Energy", price=100.0, price_updated_at=now),
    ])
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    def pos(t, shares):
        return {"ticker": t, "weight": 0.5, "shares": shares, "cost_basis": 90}

    main = await client.post("/api/v1/portfolio/", headers=headers, json={"name": "Main", "positions": [pos("AAA.NS", 9), pos("BBB.NS", 1)]})
    await client.post("/api/v1/portfolio/", headers=headers, json={"name": "Side", "positions": [pos("AAA.NS", 1), pos("BBB.NS", 1)]})
    await client.put("/api/v1/portfolio/target-mix", headers=headers,
                     json={"equity": 50, "debt": 50, "cash": 0, "gold": 0, "max_stock": 20, "max_sector": 35})
    url = f"/api/v1/portfolio/{main.json()['id']}/balance"
    body = (await client.get(url, headers=headers)).json()
    kinds = [(f["kind"], f["ticker"]) for f in body["flags"]]
    assert ("stock", "AAA.NS") in kinds and ("mix", None) in kinds and ("elsewhere", "BBB.NS") in kinds
    assert body["mix"] == {"INR": {"equity": 100}}
    assert body["target"]["equity"] == 50 and body["target"]["is_default"] is False
    assert [(t["action"], t["ticker"], t["amount"]) for t in body["plan"]] == [("sell", "AAA.NS", 500), ("add", None, 500)]

    # 1,000 of new money covers the debt gap without selling: 2,000 total, 1,000 each
    funded = (await client.get(url + "?new_money=1000", headers=headers)).json()
    assert [(t["action"], t["asset_class"], t["amount"]) for t in funded["plan"]] == [("add", "debt", 1000)]

    assert (await client.get(url + "?new_money=-5", headers=headers)).status_code == 422

    # All portfolios as one: AAA counts once at 10 shares (1,000 of 1,200), and the plan says where it's held
    together = (await client.get("/api/v1/portfolio/balance", headers=headers)).json()
    assert together["portfolio_id"] is None
    assert [f["title"] for f in together["flags"] if f["kind"] == "stock"] == ["Example A is 83% of all your portfolios"]
    assert not [f for f in together["flags"] if f["kind"] == "elsewhere"]
    [sell] = [t for t in together["plan"] if t["action"] == "sell"]
    assert (sell["ticker"], sell["amount"], sorted(sell["held_in"])) == ("AAA.NS", 600, ["Main", "Side"])
    assert (await client.get("/api/v1/portfolio/999999/balance", headers=headers)).status_code == 404


def test_near_retirement_the_target_eases_from_equity_into_debt():
    assert (glide(MODERATE, 30).equity, glide(MODERATE, 10).equity) == (70.0, 70.0)
    assert (glide(MODERATE, 5).equity, glide(MODERATE, 5).debt) == (50.0, 40.0)
    assert (glide(MODERATE, 0).equity, glide(MODERATE, 0).debt) == (30.0, 60.0)
    low = Target(25, 60, 10, 5)
    assert glide(low, 0) == low  # already under the retirement level


def test_a_sip_fills_the_gaps_first_and_names_your_funds_in_each_class():
    holdings = [h("101", 7000, kind="fund", name="Example Flexi Cap Fund"), h("X.NS", 2000),
                h("102", 1000, kind="fund", name="Example Bond Fund", sector="Debt Scheme - Corporate Bond Fund")]
    # Of 11,000 after the SIP, debt wants 2,200 (has 1,000), cash and gold 550 each: 2,300 short, so 1,000 goes pro rata
    lines = {line.asset_class: line for line in sip_plan(holdings, MODERATE, 1000, {})}
    assert {c: line.amount for c, line in lines.items()} == {"equity": 0, "debt": 522, "cash": 239, "gold": 239}
    assert [(p.code, p.amount) for p in lines["debt"].picks] == [("102", 522)]
    assert lines["cash"].picks == [] and lines["cash"].needs_fund  # no liquid fund held yet
    # Nothing held: straight at the target weights
    assert [(line.asset_class, line.amount) for line in sip_plan([], MODERATE, 10000, {})] == [
        ("equity", 7000), ("debt", 2000), ("cash", 500), ("gold", 500)]


def test_liquid_and_gold_funds_count_by_name_not_by_what_they_own():
    liquid = h("201", 1000, kind="fund", name="Example Liquid Fund", sector="Debt Scheme - Liquid Fund")
    gold = h("202", 500, kind="fund", name="Example Gold Fund of Fund")
    look = {"201": [FundLine("91 Day T-Bill", None, "debt", 100)], "202": [FundLine("Example Gold ETF", None, "other", 100)]}
    assert (split(liquid, look), split(gold, look)) == ({"cash": 1000}, {"gold": 500})


def test_a_sip_skips_what_lags_its_peers_and_includes_stocks():
    holdings = [h("301", 6000, kind="fund", name="Good Fund"), h("302", 2000, kind="fund", name="Lagging Fund"),
                h("GOOD.NS", 2000), h("NEW.NS", 1000)]
    records = {"301": TrackRecord(15, 12, 3, "flexi cap funds"), "302": TrackRecord(9, 12, 3, "flexi cap funds"),
               "GOOD.NS": TrackRecord(30, 10, 1, "Banks stocks")}
    [line] = sip_plan(holdings, Target(100, 0, 0, 0), 1100, {}, records)
    # 1,100 across the 9,000 that keeps up (NEW.NS has no record yet, so it isn't held back)
    assert [(p.code, p.amount) for p in line.picks] == [("301", 733), ("GOOD.NS", 244), ("NEW.NS", 122)]
    assert [p.code for p in line.skipped] == ["302"] and not line.needs_fund
    records["301"] = TrackRecord(10, 12, 3, "flexi cap funds")
    [line] = sip_plan(holdings, Target(100, 0, 0, 0), 1100, {}, records)
    assert line.needs_fund and {p.code for p in line.skipped} == {"301", "302"}  # only stocks keep up: add a fund


@pytest.mark.asyncio
async def test_laggards_lists_holdings_behind_their_sector_furthest_first(client: AsyncClient, db_session, monkeypatch):
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    monkeypatch.setattr(stock_lookup, "last_close", lambda t: None)
    now = utcnow()
    # Banks return 0..20% plus the three held ones: median 9, so -5% lags by 14, 8% by 1, 12% keeps up
    peers = [Stock(ticker=f"P{i}.NS", name=f"Peer {i}", sector="Banks", price=10.0, price_updated_at=now,
                   return_1y_pct=float(r)) for i, r in enumerate((0, 5, 10, 15, 20))]
    db_session.add_all([*peers,
        Stock(ticker="LAG.NS", name="Example Lagger", sector="Banks", price=80.0, price_updated_at=now, return_1y_pct=-5.0),
        Stock(ticker="LEAD.NS", name="Example Leader", sector="Banks", price=100.0, price_updated_at=now, return_1y_pct=12.0),
        Stock(ticker="SLOW.NS", name="Example Slow", sector="Banks", price=100.0, price_updated_at=now, return_1y_pct=8.0),
        Stock(ticker="LONE.NS", name="Example Lone", sector="Rare", price=100.0, price_updated_at=now, return_1y_pct=1.0),
    ])
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    def pos(t):
        return {"ticker": t, "weight": 0.25, "shares": 10, "cost_basis": 100}
    await client.post("/api/v1/portfolio/", headers=headers, json={"name": "Main", "positions": [pos("LAG.NS"), pos("LEAD.NS")]})
    await client.post("/api/v1/portfolio/", headers=headers, json={"name": "Side", "positions": [pos("SLOW.NS"), pos("LONE.NS")]})
    body = (await client.get("/api/v1/portfolio/laggards", headers=headers)).json()
    got = [(g["code"], g["behind"], g["peers"], g["gain"], g["held_in"]) for g in body["laggards"]]
    assert got == [("LAG.NS", 14.0, "Banks stocks", -200.0, ["Main"]), ("SLOW.NS", 1.0, "Banks stocks", 0.0, ["Side"])]
    assert body["keeping_up"] == 1 and body["unchecked"] == ["Example Lone"]  # too few peers in its sector
    assert (await client.get("/api/v1/portfolio/laggards")).status_code in (401, 403)


@pytest.mark.asyncio
async def test_retirement_goal_saves_ages_and_counts_what_you_hold(client: AsyncClient, db_session, monkeypatch):
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    monkeypatch.setattr(stock_lookup, "last_close", lambda t: None)
    db_session.add(Stock(ticker="AAA.NS", name="Example A", sector="Banks", price=100.0, price_updated_at=utcnow()))
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    url = "/api/v1/portfolio/retirement-goal"
    assert (await client.get(url, headers=headers)).json() == {"goal": None, "invested": 0, "set_aside": 0}

    for name in ("One", "Two"):  # every portfolio counts
        await client.post("/api/v1/portfolio/", headers=headers, json={
            "name": name, "positions": [{"ticker": "AAA.NS", "weight": 1, "shares": 10, "cost_basis": 90}]})
    goal = {"age": 30, "retire_age": 60, "life_age": 85, "expense": 50000, "inflation": 6,
            "pre_return": 12, "post_return": 8, "monthly_now": 20000}
    saved = await client.put(url, headers=headers, json=goal)
    assert saved.status_code == 200 and saved.json()["saved_on"] == date.today().isoformat()
    body = (await client.get(url, headers=headers)).json()
    assert body["invested"] == 2000 and body["goal"]["age"] == 30

    user = (await db_session.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    await db_session.refresh(user)
    user.retirement_goal = {**user.retirement_goal, "saved_on": (date.today() - timedelta(days=731)).isoformat()}
    await db_session.commit()
    assert (await client.get(url, headers=headers)).json()["goal"]["age"] == 32  # two years on

    # Money set aside for other goals isn't counted toward retirement
    goals_url = "/api/v1/portfolio/goals"
    assert (await client.get(goals_url, headers=headers)).json() == {"goals": []}
    house = {"name": "House", "target": 1500000, "by": (date.today() + timedelta(days=1830)).isoformat(), "set_aside": 1500}
    put = await client.put(goals_url, headers=headers, json={"goals": [house, {**house, "name": "Car", "set_aside": 2000}]})
    assert put.status_code == 200 and put.json()["goals"][0]["inflation"] == 6
    assert put.json()["goals"][0]["kind"] == "other"  # goals saved before kinds read back as "other"
    kinded = await client.put(goals_url, headers=headers, json={"goals": [{**house, "kind": "emergency"}]})
    assert kinded.json()["goals"][0]["kind"] == "emergency"
    assert (await client.put(goals_url, headers=headers, json={"goals": [{**house, "kind": "yacht"}]})).status_code == 422
    await client.put(goals_url, headers=headers, json={"goals": [house, {**house, "name": "Car", "set_aside": 2000}]})
    body = (await client.get(url, headers=headers)).json()
    assert body["set_aside"] == 3500 and body["invested"] == 0  # never below zero
    await client.put(goals_url, headers=headers, json={"goals": [house]})
    assert (await client.get(url, headers=headers)).json()["invested"] == 500
    assert (await client.put(goals_url, headers=headers, json={"goals": [{**house, "target": 0}]})).status_code == 422
    assert (await client.put(goals_url, headers=headers, json={"goals": [house] * 11})).status_code == 422
    assert (await client.put(goals_url, headers=headers, json={"goals": []})).json() == {"goals": []}
    assert (await client.get(url, headers=headers)).json()["invested"] == 2000
    assert (await client.get(goals_url)).status_code in (401, 403)

    bad = await client.put(url, headers=headers, json={**goal, "retire_age": 25})
    assert bad.status_code == 422 and "Ages must run" in bad.text
    assert (await client.delete(url, headers=headers)).status_code == 204
    assert (await client.get(url, headers=headers)).json()["goal"] is None
    assert (await client.get(url)).status_code in (401, 403)


def test_a_verdict_reads_differently_for_a_stock_you_own_and_one_you_dont():
    from dataclasses import replace

    holdings = [h("A.NS", 4000, "Financials"), h("B.NS", 1000, "Financials"), h("C.NS", 1000, "Technology"),
                h("100", 2000, kind="fund", name="Example Flexi Cap Fund")]
    look = {"100": [FundLine("A Ltd", "A.NS", "equity", 50, "Financials"), FundLine("D Ltd", "D.NS", "equity", 50, "Technology")]}

    def fit(ticker, sector, target=MODERATE):
        return stock_fit(holdings, look, target, ticker, sector, "INR")

    a = fit("A.NS", "Financials")  # 4,000 direct + 1,000 through the fund, of 8,000
    assert (a.held, a.direct, a.via_funds, a.stock_pct, a.sector_pct) == (True, 4000, 1000, 62.5, 75.0)
    assert stance("Buy", False, a)[0] == "Keep, don't add"  # above the 20% one-company limit
    assert stance("Hold", False, a)[0] == "Keep, maybe trim"
    assert stance("Avoid", False, a)[0] == "Review it"
    assert stance("Avoid", True, a)[0] == "Worth a review"  # weak numbers alone aren't a sell call
    assert stance("Hold", False, fit("C.NS", "Technology"))[0] == "Keep holding"

    assert stance("Buy", False, fit("NEW.NS", "Financials"))[0] == "Crowded sector"  # 75% against a 35% limit
    action, note = stance("Buy", False, fit("NEW.NS", "Technology"))  # 1,000 + 1,000 in the fund = 25%
    assert action == "Candidate to buy" and "Technology is 25% of your portfolio" in note
    assert stance("Buy", False, fit("NEW.NS", "Technology", replace(MODERATE, max_sector=28)))[0] == "Buy, mind the sector"
    assert "₹1,000 of it through your funds" in stance("Buy", False, fit("D.NS", "Technology"))[1]
    assert stance("Hold", False, fit("NEW.NS", "Energy"))[0] == "No rush to buy"
    assert stance("Avoid", False, fit("NEW.NS", "Energy"))[0] == "Leave it out"
    assert stance("Unrated", False, fit("NEW.NS", "Energy")) is None
    assert stock_fit([], {}, MODERATE, "NEW.NS", "Energy", "INR").sector_pct is None  # owns nothing: no %


def test_a_stock_sell_says_how_many_whole_shares_and_a_fund_sell_does_not():
    from app.services.portfolio_balance import shares_to_sell

    stock = SimpleNamespace(**vars(h("A.NS", 1000)), price=100.0, shares=10.0)
    assert shares_to_sell(stock, 1000) == 10  # the whole holding
    assert shares_to_sell(stock, 340) == 3
    assert shares_to_sell(stock, 20) == 1  # never zero: a sell of nothing isn't an order
    assert shares_to_sell(SimpleNamespace(**vars(h("123", 1000, kind="fund")), price=10.0, shares=100.0), 500) is None
    assert shares_to_sell(SimpleNamespace(**vars(h("B.NS", 1000)), price=None, shares=10.0), 500) is None

    plan = rebalance_plan([stock, h("D", 0.0)], Target(0, 100, 0, 0, max_stock=100), {})
    assert [(t.ticker, t.shares) for t in plan if t.action == "sell"] == [("A.NS", 10)]
