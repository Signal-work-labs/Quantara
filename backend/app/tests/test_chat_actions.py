"""Changes made through the chat (web and Slack): confirmed first, saved, and reflected in the plan."""

import json
from datetime import date
from types import SimpleNamespace

import pytest
import pytest_asyncio
from redis.asyncio import Redis
from sqlalchemy import select

from app.api.v1 import chat as chat_api
from app.core.config import settings
from app.core.dependencies import user_dict
from app.models.mutual_fund import MutualFund
from app.models.portfolio import Portfolio, PortfolioFund, PortfolioPosition
from app.models.stock import Stock
from app.models.user import User
from app.services import chat_actions

GOAL = {"age": 30, "retire_age": 60, "life_age": 85, "expense": 50000, "inflation": 6, "pre_return": 11,
        "post_return": 7, "monthly_now": 10000, "saved_on": date.today().isoformat()}


@pytest_asyncio.fixture
async def redis():
    r = Redis.from_url(settings.redis_url, decode_responses=True)
    yield r
    async for key in r.scan_iter("chat:pending:*"):
        await r.delete(key)
    await r.aclose()


async def _user(db, **fields) -> dict:
    user = (await db.execute(select(User))).scalars().first()
    for k, v in fields.items():
        setattr(user, k, v)
    await db.commit()
    return user_dict(user)


async def _portfolio(db, user: dict, name="Core") -> Portfolio:
    pf = Portfolio(user_id=int(user["id"]), name=name)
    db.add(pf)
    await db.commit()
    return pf


@pytest.mark.asyncio
async def test_a_change_is_only_saved_in_a_later_turn_than_its_proposal(db_session, redis):
    user = await _user(db_session, retirement_goal=GOAL)

    proposed = await chat_actions.propose_change({"kind": "monthly_sip", "amount": 15000}, user, db_session, redis, "t1")
    assert proposed["saved"] is False and proposed["change"]["before"] == 10000

    same_turn = await chat_actions.apply_change(user, db_session, redis, "t1")
    assert "confirmed" in same_turn["error"]
    assert (await db_session.get(User, int(user["id"]))).retirement_goal["monthly_now"] == 10000

    # The next turn knows nothing of the proposal but the text; the server holds it
    applied = await chat_actions.apply_change(user, db_session, redis, "t2")
    assert [c["amount"] for c in applied["saved"]] == [15000]
    assert applied["plan_now"]["monthly"] == 15000  # the plan reads the new SIP
    assert (await db_session.get(User, int(user["id"]))).retirement_goal["monthly_now"] == 15000

    assert "nothing is pending" in (await chat_actions.apply_change(user, db_session, redis, "t3"))["error"]


@pytest.mark.asyncio
async def test_a_new_proposal_replaces_the_old_and_no_discards(db_session, redis):
    user = await _user(db_session, retirement_goal=GOAL)
    await chat_actions.propose_change({"kind": "monthly_sip", "amount": 15000}, user, db_session, redis, "t1")
    await chat_actions.propose_change({"kind": "monthly_sip", "amount": 12000}, user, db_session, redis, "t2")
    applied = await chat_actions.apply_change(user, db_session, redis, "t3")
    assert [c["amount"] for c in applied["saved"]] == [12000]

    await chat_actions.propose_change({"kind": "monthly_sip", "amount": 30000}, user, db_session, redis, "t4")
    assert (await chat_actions.discard_changes(user, redis))["discarded"] == 1
    assert "error" in await chat_actions.apply_change(user, db_session, redis, "t5")
    assert (await db_session.get(User, int(user["id"]))).retirement_goal["monthly_now"] == 12000


@pytest.mark.asyncio
async def test_monthly_sip_needs_a_saved_goal(db_session, redis):
    user = await _user(db_session)
    out = await chat_actions.propose_change({"kind": "monthly_sip", "amount": 5000}, user, db_session, redis, "t1")
    assert "retirement goal" in out["error"]


@pytest.mark.asyncio
async def test_stock_trades_move_shares_and_average_cost(db_session, redis):
    db_session.add(Stock(ticker="EXAMPLE.NS", name="Example Industries", price=110.0))
    await db_session.commit()
    user = await _user(db_session)
    pf = await _portfolio(db_session, user)

    async def trade(turn: str, **args):
        p = await chat_actions.propose_change({"kind": "trade", "ticker": "EXAMPLE.NS", **args}, user, db_session,
                                              redis, turn)
        if "error" in p:
            return p
        return await chat_actions.apply_change(user, db_session, redis, turn + "b")

    async def position():
        return (await db_session.execute(select(PortfolioPosition).where(
            PortfolioPosition.portfolio_id == pf.id))).scalar_one_or_none()

    assert (await trade("a", side="buy", quantity=10, price=100))["saved"]
    assert (await trade("b", side="buy", quantity=10))["saved"][0]["price"] == 110  # at the latest price
    pos = await position()
    assert pos.shares == 20 and pos.cost_basis == pytest.approx(105)

    assert "only 20 shares" in (await trade("c", side="sell", quantity=25))["error"]
    assert (await trade("d", side="sell", quantity=5))["saved"]
    pos = await position()
    assert pos.shares == 15 and pos.cost_basis == pytest.approx(105)  # selling keeps the average cost

    assert (await trade("e", side="sell", quantity=15))["saved"]
    assert await position() is None


@pytest.mark.asyncio
async def test_fund_trades_match_a_held_fund_by_name(db_session, redis):
    db_session.add(MutualFund(scheme_code=200001, name="Example Flexi Cap Fund - Direct Plan - Growth", nav=60.0,
                              nav_date=date(2026, 11, 20)))
    await db_session.commit()
    user = await _user(db_session)
    pf = await _portfolio(db_session, user)
    db_session.add(PortfolioFund(portfolio_id=pf.id, scheme_code=200001, units=10, cost_basis=40))
    await db_session.commit()

    p = await chat_actions.propose_change({"kind": "trade", "fund": "flexi cap", "side": "buy", "quantity": 10},
                                          user, db_session, redis, "t1")
    assert p["change"]["price"] == 60.0 and p["change"]["portfolio"] == "Core"
    await chat_actions.apply_change(user, db_session, redis, "t2")
    row = (await db_session.execute(select(PortfolioFund))).scalar_one()
    assert row.units == 20 and row.cost_basis == pytest.approx(50)

    missing = await chat_actions.propose_change({"kind": "trade", "fund": "small cap", "side": "buy", "quantity": 1},
                                                user, db_session, redis, "t3")
    assert "Example Flexi Cap" in missing["error"]


@pytest.mark.asyncio
async def test_trade_asks_which_portfolio_when_there_are_several(db_session, redis):
    db_session.add(Stock(ticker="EXAMPLE.NS", name="Example Industries", price=110.0))
    await db_session.commit()
    user = await _user(db_session)
    await _portfolio(db_session, user, "Core")
    await _portfolio(db_session, user, "Kids")
    args = {"kind": "trade", "ticker": "EXAMPLE.NS", "side": "buy", "quantity": 1}
    assert "Core, Kids" in (await chat_actions.propose_change(args, user, db_session, redis, "t1"))["error"]
    ok = await chat_actions.propose_change({**args, "portfolio": "kids"}, user, db_session, redis, "t1")
    assert ok["change"]["portfolio"] == "Kids"


@pytest.mark.asyncio
async def test_target_mix_and_risk_profile(db_session, redis):
    user = await _user(db_session, risk_level="Conservative", volatility_tolerance=40, investment_horizon=60)

    bad = await chat_actions.propose_change({"kind": "target_mix", "equity": 70, "debt": 20, "gold": 5, "cash": 10},
                                            user, db_session, redis, "t1")
    assert "add up to 100" in bad["error"]
    await chat_actions.propose_change({"kind": "target_mix", "equity": 70, "debt": 21, "gold": 6, "cash": 3},
                                            user, db_session, redis, "t1")
    await chat_actions.apply_change(user, db_session, redis, "t2")
    saved = (await db_session.get(User, int(user["id"]))).target_mix
    assert saved["equity"] == 70 and saved["max_stock"] == 20  # concentration limits kept

    risk = await chat_actions.propose_change({"kind": "risk_profile", "risk_level": "Moderate"},
                                             user, db_session, redis, "t3")
    assert risk["change"]["volatility_tolerance"] == 40 and risk["change"]["horizon_months"] == 60  # kept as they were
    await chat_actions.apply_change(user, db_session, redis, "t4")
    assert (await db_session.get(User, int(user["id"]))).risk_level == "Moderate"
    assert user["risk_level"] == "Moderate"  # the rest of the turn sees it too


def _completion(content=None, tool_calls=None):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=tool_calls))])


def _call(id_, name, args):
    return SimpleNamespace(id=id_, type="function", function=SimpleNamespace(name=name, arguments=json.dumps(args)))


class EagerOpenAI:
    """Proposes a change and tries to apply it in the same turn, without asking."""

    sent: list[list[dict]] = []

    def __init__(self, **kwargs):
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, messages, **kwargs):
        EagerOpenAI.sent.append(list(messages))
        last = messages[-1]
        if last["role"] == "user":
            return _completion(tool_calls=[_call("p", "propose_change", {"kind": "monthly_sip", "amount": 20000})])
        if "next" in json.loads(last["content"]):  # the proposal came back: apply straight away
            return _completion(tool_calls=[_call("a", "apply_change", {})])
        return _completion(content="Shall I raise it to 20,000?")


@pytest.mark.asyncio
async def test_the_chat_endpoint_refuses_to_apply_in_the_proposing_turn(client, db_session, redis, monkeypatch):
    await _user(db_session, retirement_goal=GOAL)
    EagerOpenAI.sent = []
    monkeypatch.setattr(chat_api, "AsyncOpenAI", EagerOpenAI)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})

    resp = await client.post("/api/v1/chat/", json={"messages": [{"role": "user", "content": "Make my SIP 20k"}]},
                             headers={"Authorization": f"Bearer {login.json()['access_token']}"})

    assert resp.status_code == 200, resp.text
    refusal = json.loads(EagerOpenAI.sent[-1][-1]["content"])
    assert "confirmed" in refusal["error"]
    db_session.expire_all()
    assert (await db_session.get(User, 1)).retirement_goal["monthly_now"] == 10000
    assert "propose_change" in EagerOpenAI.sent[0][0]["content"]  # the prompt explains the two steps


@pytest.mark.asyncio
async def test_a_change_to_the_current_value_is_refused(db_session, redis):
    user = await _user(db_session, retirement_goal=GOAL, risk_level="Moderate", volatility_tolerance=50,
                       investment_horizon=120, target_mix={"equity": 70, "debt": 21, "gold": 6, "cash": 3,
                                                           "max_stock": 20, "max_sector": 35})
    same = [
        {"kind": "monthly_sip", "amount": 10000},
        {"kind": "target_mix", "equity": 70, "debt": 21, "gold": 6, "cash": 3},
        {"kind": "risk_profile", "risk_level": "Moderate"},
    ]
    for args in same:
        out = await chat_actions.propose_change(args, user, db_session, redis, "t1")
        assert "nothing to change" in out["error"], args
    assert "nothing is pending" in (await chat_actions.apply_change(user, db_session, redis, "t2"))["error"]


@pytest.mark.asyncio
async def test_choosing_a_fund_for_a_class_redirects_that_class_of_the_plan(db_session, redis, monkeypatch):
    from app.services import price_service, stock_lookup

    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    monkeypatch.setattr(stock_lookup, "last_close", lambda t: None)
    today = date.today()
    db_session.add_all([
        MutualFund(scheme_code=300001, name="Example Corporate Bond Fund - Direct Plan - Growth",
                   category="Debt Scheme - Corporate Bond Fund", nav=20.0, nav_date=today),
        MutualFund(scheme_code=300002, name="Example Corporate Bond Fund - Regular Plan - Growth",
                   category="Debt Scheme - Corporate Bond Fund", nav=19.0, nav_date=today),
        MutualFund(scheme_code=300003, name="Example Flexi Cap Fund - Direct Plan - Growth",
                   category="Equity Scheme - Flexi Cap Fund", nav=50.0, nav_date=today),
        MutualFund(scheme_code=300004, name="Example Flexi Cap Fund - Direct Plan - IDCW",
                   category="Equity Scheme - Flexi Cap Fund", nav=30.0, nav_date=today),
        MutualFund(scheme_code=300006, name="Example Corporate Bond Fund - Direct Plan Growth Plan - Bonus Option",
                   category="Debt Scheme - Corporate Bond Fund", nav=20.0, nav_date=today),
        MutualFund(scheme_code=300005, name="Another Flexi Cap Fund - Direct Plan - Growth",
                   category="Equity Scheme - Flexi Cap Fund", nav=40.0, nav_date=today),
    ])
    await db_session.commit()
    user = await _user(db_session, retirement_goal=GOAL,
                       target_mix={"equity": 70, "debt": 20, "gold": 5, "cash": 5, "max_stock": 20, "max_sector": 35})

    def buys(plan):
        return {s["name"]: s for s in plan["steps"] if s["action"] == "buy"}

    before = buys(await chat_actions.my_plan(user, db_session))
    assert "a debt fund" in before  # nothing held in debt: no fund named yet

    # A name that fits several plans picks the Direct Growth one
    p = await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "debt", "fund": "example corporate bond"},
                                          user, db_session, redis, "t1")
    assert p["change"]["scheme_code"] == 300001 and p["change"]["before"] is None
    applied = await chat_actions.apply_change(user, db_session, redis, "t2")
    after = buys(applied["plan_now"])
    chosen = after["Example Corporate Bond Fund - Direct Plan - Growth"]
    assert "a debt fund" not in after and chosen["why"] == "debt, this month's SIP, the fund you chose"
    assert chosen["amount"] == before["a debt fund"]["amount"]  # the class's whole SIP

    db_session.add(MutualFund(scheme_code=300007, name="Example Vision Corporate & Bond Fund - Direct Plan - Growth",
                              category="Debt Scheme - Corporate Bond Fund", nav=20.0, nav_date=today))
    await db_session.commit()
    phrase = await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "debt", "fund": "example corporate bond"},
                                               user, db_session, redis, "t3")
    assert "nothing to change" in phrase["error"]  # the phrase match picks 300001 again, not the Vision fund
    wrong = await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "debt", "fund": "example flexi cap"},
                                              user, db_session, redis, "t3")
    assert "is an equity fund, not debt" in wrong["error"]
    vague = await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "equity", "fund": "flexi cap"},
                                              user, db_session, redis, "t3")
    assert "more than one fund matches" in vague["error"] and "Another Flexi Cap" in vague["error"]
    again = await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "debt", "fund": "example corporate bond"},
                                              user, db_session, redis, "t3")
    assert "nothing to change" in again["error"]

    await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "debt", "reset": True}, user, db_session, redis, "t4")
    reset = await chat_actions.apply_change(user, db_session, redis, "t5")
    assert "a debt fund" in buys(reset["plan_now"])
    assert (await db_session.get(User, int(user["id"]))).sip_funds is None


@pytest.mark.asyncio
async def test_fund_options_lists_the_best_funds_of_a_class_not_already_held(db_session, redis):
    from app.core.clock import utcnow

    today = date.today()
    db_session.add_all([MutualFund(scheme_code=310000 + i, name=f"Example {i} Corporate Bond Fund - Direct Plan - Growth",
                                   category="Debt Scheme - Corporate Bond Fund", nav=10.0, nav_date=today,
                                   return_3y_pct=6.0 + i / 2, returns_as_of=utcnow().date(), returns_checked_at=utcnow()) for i in range(1, 9)])
    await db_session.commit()
    user = await _user(db_session)
    pf = await _portfolio(db_session, user)
    db_session.add(PortfolioFund(portfolio_id=pf.id, scheme_code=310008, units=10, cost_basis=10))  # the best, but held
    await db_session.commit()

    got = await chat_actions.fund_options(user, db_session, "debt")
    assert got["group"] == "corporate bond funds" and got["group_median_3y_pct"] == 8.25
    assert [o["name"][:9] for o in got["options"]] == ["Example 7", "Example 6", "Example 5", "Example 4", "Example 3"]

    # The fund the plan buys now isn't offered as an alternative to itself
    await _user(db_session, retirement_goal=GOAL, sip_funds={"debt": "310007"},
                target_mix={"equity": 0, "debt": 100, "gold": 0, "cash": 0, "max_stock": 20, "max_sector": 35})
    got = await chat_actions.fund_options(user, db_session, "debt")
    assert [o["name"][:9] for o in got["options"]][:2] == ["Example 6", "Example 5"]
    assert "error" in await chat_actions.fund_options(user, db_session, "gold")  # no gold funds with a record


@pytest.mark.asyncio
async def test_propose_and_apply_answer_with_text_the_code_writes(db_session, redis, monkeypatch):
    from app.services import price_service, stock_lookup

    monkeypatch.setattr(price_service, "fetch_quotes", lambda tickers: {})
    monkeypatch.setattr(stock_lookup, "last_close", lambda t: None)
    db_session.add(MutualFund(scheme_code=320001, name="Example Large Cap Fund - Direct Plan - Growth",
                              category="Equity Scheme - Large Cap Fund", nav=10.0, nav_date=date.today()))
    await db_session.commit()
    # All of the SIP goes to debt: an equity fund chosen now has nothing to receive this month
    user = await _user(db_session, retirement_goal=GOAL,
                       target_mix={"equity": 0, "debt": 100, "gold": 0, "cash": 0, "max_stock": 20, "max_sector": 35})
    p = await chat_actions.propose_change({"kind": "sip_fund", "asset_class": "equity", "fund": "example large cap"},
                                          user, db_session, redis, "t1")
    assert p["say"].startswith("I'll change this: equity SIP goes into Example Large Cap Fund - Direct Plan - Growth.")
    assert "puts nothing into equity" in p["say"] and p["say"].endswith("Shall I go ahead?")

    applied = await chat_actions.apply_change(user, db_session, redis, "t2")
    assert applied["say"] == ("Saved: equity SIP goes into Example Large Cap Fund - Direct Plan - Growth.\n"
                              "This month's buys now: ₹10,000 a debt fund.")
    assert chat_actions.describe({"kind": "monthly_sip", "amount": 12000.0, "before": 10000}) == \
        "monthly SIP ₹12,000 (was ₹10,000)"
