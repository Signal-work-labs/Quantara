from datetime import date, datetime

import pytest
from httpx import AsyncClient
from redis.asyncio import Redis

from app.api.v1.portfolio import ActionPlan, PlanStep
from app.core.clock import utcnow
from app.core.config import settings
from app.models.stock import Stock
from app.services import monthly_plan, price_service, stock_lookup
from app.services.event_alerts import IST


@pytest.mark.asyncio
async def test_action_plan_buys_with_the_sip_trims_over_the_limit_and_lists_what_to_review(
        client: AsyncClient, db_session, monkeypatch):
    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    monkeypatch.setattr(stock_lookup, "last_close", lambda t: None)
    now = utcnow()
    # Banks return 0..20% (median of all eight is 9): the held bank at -5% trails by 14
    db_session.add_all([Stock(ticker=f"P{i}.NS", name=f"Peer {i}", sector="Banks", price=10.0, price_updated_at=now,
                              return_1y_pct=float(r)) for i, r in enumerate((0, 5, 10, 15, 20))])
    db_session.add_all([
        Stock(ticker="BIG.NS", name="Example Big", sector="Energy", price=100.0, price_updated_at=now),
        Stock(ticker="LAG.NS", name="Example Lagger", sector="Banks", price=80.0, price_updated_at=now, return_1y_pct=-5.0),
        Stock(ticker="OK1.NS", name="Example One", sector="Banks", price=100.0, price_updated_at=now, return_1y_pct=12.0),
        Stock(ticker="OK2.NS", name="Example Two", sector="Banks", price=100.0, price_updated_at=now, return_1y_pct=8.0),
    ])
    await db_session.commit()
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    def pos(t, shares):
        return {"ticker": t, "weight": 0.25, "shares": shares, "cost_basis": 100}
    # BIG is ₹6,000 of ₹10,600: well over a 20% company limit
    await client.post("/api/v1/portfolio/", headers=headers, json={"name": "Kite", "positions": [
        pos("BIG.NS", 60), pos("LAG.NS", 10), pos("OK1.NS", 20), pos("OK2.NS", 18)]})
    await client.put("/api/v1/portfolio/target-mix", headers=headers,
                     json={"equity": 70, "debt": 20, "cash": 5, "gold": 5, "max_stock": 20, "max_sector": 100})
    url = "/api/v1/portfolio/action-plan"

    nothing_saved = (await client.get(url, headers=headers)).json()
    assert nothing_saved["monthly"] is None and not [s for s in nothing_saved["steps"] if s["action"] == "buy"]

    await client.put("/api/v1/portfolio/retirement-goal", headers=headers, json={
        "age": 30, "retire_age": 60, "life_age": 85, "expense": 50000, "inflation": 6, "pre_return": 12,
        "post_return": 8, "monthly_now": 10000})
    body = (await client.get(url, headers=headers)).json()
    assert body["monthly"] == 10000  # from the saved goal
    buys = [s for s in body["steps"] if s["action"] == "buy"]
    # Gaps first, the rest at the target mix; equity goes to what keeps up with its sector, never to BIG being trimmed
    assert {s["name"] for s in buys} == {"a debt fund", "a cash fund", "a gold fund", "Example One"}
    assert sum(s["amount"] for s in buys) == 10000 and all(s["amount"] % 500 == 0 for s in buys)  # ₹500 steps
    sells = [s for s in body["steps"] if s["action"] == "sell"]
    assert [(s["code"], s["where"]) for s in sells] == [("BIG.NS", ["Kite"])]
    # (6,000 - x) / (10,600 - x) = 20%: x = 4,850, and nothing more; the SIP fixes the mix without selling
    assert sells[0]["amount"] == 4850
    reviews = [s for s in body["steps"] if s["action"] == "review"]
    assert reviews[0]["code"] == "LAG.NS" and reviews[0]["why"].startswith("14 points a year behind Banks stocks")
    assert "₹200 loss" in reviews[0]["why"]

    given = (await client.get(url, headers=headers, params={"monthly": 5000})).json()
    assert sum(s["amount"] for s in given["steps"] if s["action"] == "buy") == 5000
    assert (await client.get(url)).status_code in (401, 403)


def test_buys_round_to_500_steps_and_keep_the_total():
    from app.services.portfolio_balance import round_to_step

    assert round_to_step([7598, 780, 523, 1099]) == [7500, 1000, 500, 1000]
    assert round_to_step([3333.4, 3333.3, 3333.3]) == [3500, 3500, 3000]
    assert round_to_step([9800, 200]) == [10000, 0]  # too small for a step: its money goes to the biggest loser
    assert round_to_step([]) == []


def test_plan_text_is_a_checklist_by_action():
    plan = ActionPlan(monthly=20000, basis="x", review_count=1, steps=[
        PlanStep(action="buy", kind="fund", code="1", name="Example Bond Fund", amount=15000, where=["Coin"], why="debt, this month's SIP"),
        PlanStep(action="buy", kind="fund", code="gold", name="a gold fund", amount=5000, why="gold: nothing you hold fits yet"),
        PlanStep(action="sell", kind="stock", code="BIG.NS", name="Example Big", amount=123456, where=["Kite"], why="above your one-company limit"),
        PlanStep(action="review", kind="stock", code="LAG.NS", name="Example Lagger", where=["Kite"], why="14 points a year behind Banks stocks"),
    ])
    text = monthly_plan.plan_text(plan, date(2030, 1, 1))
    assert "Your plan for January" in text and "*Buy, ₹20,000 SIP*" in text
    assert "☐ ₹15,000 Example Bond Fund (in Coin): debt, this month's SIP" in text
    assert "☐ ₹5,000 a gold fund (new): gold" in text
    assert "☐ ₹1,23,456 Example Big (in Kite): above your one-company limit" in text
    assert "☐ Example Lagger (in Kite): 14 points a year behind Banks stocks" in text
    more = monthly_plan.plan_text(plan.model_copy(update={"review_count": 9}), date(2030, 1, 1))
    assert "…and 8 more on the Portfolios page" in more
    empty = monthly_plan.plan_text(ActionPlan(monthly=None, steps=[]), date(2030, 1, 1))
    assert "Save what you invest each month" in empty and "Nothing to do this month." in empty


def test_goals_show_what_each_needs_a_month():
    from app.api.v1.portfolio import Goal, GoalStatus, goal_status

    today = date(2030, 1, 1)
    car = Goal(name="Car", target=100000, by=date(2032, 1, 1), inflation=6, return_pct=12, set_aside=20000, monthly_now=3000)
    # 24 months: cost 1,00,000 x 1.06^2; the 20,000 grows at 1%/month; the rest from monthly payments at each month's start
    assert goal_status(car, today) == GoalStatus(name="Car", by=date(2032, 1, 1), cost=112360, monthly_now=3000,
                                                 monthly_needed=3192, on_track=False)
    assert goal_status(car.model_copy(update={"monthly_now": 3200}), today).on_track
    late = goal_status(car.model_copy(update={"by": date(2029, 6, 1)}), today)
    assert late.monthly_needed is None and not late.on_track  # date passed, still short
    funded = goal_status(car.model_copy(update={"set_aside": 200000, "monthly_now": 0}), today)
    assert funded.monthly_needed == 0 and funded.on_track

    plan = ActionPlan(monthly=None, steps=[], goals=[
        goal_status(car, today), funded.model_copy(update={"name": "Trip"}), late.model_copy(update={"name": "Bike"})])
    text = monthly_plan.plan_text(plan, today)
    assert "*Your other goals*" in text
    assert "☐ Car: invest ₹3,192 a month (now ₹3,000) for ₹1,12,360 by Jan 2032" in text
    assert "✓ Trip: on track for" in text
    assert "☐ Bike: Jun 2029 has passed and it is short of" in text
    assert "Nothing to do this month." not in text


@pytest.mark.asyncio
async def test_monthly_plan_goes_once_in_the_first_week_and_retries_a_failed_send(monkeypatch):
    sent: list[int] = []
    up = [False]

    async def fake_slack(text, uid):
        sent.append(uid)
        return up[0]

    async def built(db, uid, today):
        return f"plan for {uid}"
    monkeypatch.setattr(settings, "slack_bot_token", "x")
    monkeypatch.setattr(settings, "slack_users", "UEXAMPLE:8")
    monkeypatch.setattr("app.services.notify.notify_slack", fake_slack)
    monkeypatch.setattr(monthly_plan, "build_plan", built)
    key = "plan:sent:2030-01:8"
    redis = Redis.from_url(settings.redis_url)
    await redis.delete(key)
    try:
        assert not await monthly_plan.send_monthly_plan_if_due(datetime(2030, 1, 1, 8, tzinfo=IST))  # too early
        assert not await monthly_plan.send_monthly_plan_if_due(datetime(2030, 1, 9, 10, tzinfo=IST))  # past the first week
        assert not await monthly_plan.send_monthly_plan_if_due(datetime(2030, 1, 1, 9, 5, tzinfo=IST))  # Slack down
        up[0] = True
        assert await monthly_plan.send_monthly_plan_if_due(datetime(2030, 1, 3, 9, tzinfo=IST))  # missed the 1st: still sent
        assert not await monthly_plan.send_monthly_plan_if_due(datetime(2030, 1, 4, 9, tzinfo=IST))
        assert sent == [8, 8]
    finally:
        await redis.delete(key)
        await redis.aclose()
