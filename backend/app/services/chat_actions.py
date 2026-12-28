"""Changes the chat assistant can make for the user (web chat and the Slack bot), and the plan they feed.

A change is two steps. propose_change validates it and keeps it pending for the user; apply_change
saves the pending changes, but only those proposed in an earlier turn, so the user has sent a
message (their confirmation) in between. The assistant can't propose and apply in one go.
Pending changes live on the server: the next turn's conversation is only the visible text.
"""

import json
from datetime import date, timedelta
from types import SimpleNamespace
from typing import Any

from openai.types.chat import ChatCompletionToolParam
from pydantic import ValidationError
from sqlalchemy import select

from app.models.mutual_fund import MutualFund
from app.models.portfolio import Portfolio, PortfolioFund, PortfolioPosition
from app.models.user import User

PENDING_TTL = 1800  # proposals wait 30 minutes for the user's yes

TOOLS: list[ChatCompletionToolParam] = [
    {"type": "function", "function": {
        "name": "my_plan",
        "description": "This month's action plan, worked out from the user's data right now: where the "
                       "monthly SIP goes, trims, and holdings to look at again.",
        "parameters": {"type": "object", "properties": {}},
    }},
    {"type": "function", "function": {
        "name": "propose_change",
        "description": "Check a change the user asked for and keep it pending. Nothing is saved: show the "
                       "user the summary and ask them to confirm. A new proposal for the same thing replaces "
                       "the pending one. kind and its fields: monthly_sip {amount}; "
                       "target_mix {equity, debt, gold, cash} in % adding to 100; risk_profile {risk_level, "
                       "volatility_tolerance?, horizon_months?}; sip_fund {asset_class, fund (a mutual fund's name) or "
                       "reset: true}: the fund that class's monthly SIP goes into instead of what is held; "
                       "trade {side, quantity, ticker for a stock or "
                       "fund for a held mutual fund's name, price? (default: latest), portfolio? (name, needed "
                       "when there is more than one)}.",
        "parameters": {"type": "object", "properties": {
            "kind": {"type": "string", "enum": ["monthly_sip", "target_mix", "risk_profile", "sip_fund", "trade"]},
            "asset_class": {"type": "string", "enum": ["equity", "debt", "gold", "cash"]},
            "reset": {"type": "boolean"},
            "amount": {"type": "number"},
            "equity": {"type": "number"}, "debt": {"type": "number"},
            "gold": {"type": "number"}, "cash": {"type": "number"},
            "risk_level": {"type": "string", "enum": ["Conservative", "Moderate", "Aggressive"]},
            "volatility_tolerance": {"type": "number"}, "horizon_months": {"type": "integer"},
            "side": {"type": "string", "enum": ["buy", "sell"]},
            "quantity": {"type": "number"}, "ticker": {"type": "string"}, "fund": {"type": "string"},
            "price": {"type": "number"}, "portfolio": {"type": "string"},
        }, "required": ["kind"]},
    }},
    {"type": "function", "function": {
        "name": "fund_options",
        "description": "The best Direct Growth funds for an asset class's SIP, by 3-year return against their group's "
                       "median, leaving out funds the user holds and the one the plan uses now. Use it when the user wants a different fund "
                       "for a class without naming one.",
        "parameters": {"type": "object", "properties": {
            "asset_class": {"type": "string", "enum": ["equity", "debt", "gold", "cash"]},
        }, "required": ["asset_class"]},
    }},
    {"type": "function", "function": {
        "name": "apply_change",
        "description": "Save the changes proposed earlier in this conversation, only after the user has "
                       "replied yes to them. Returns what was saved and the updated plan.",
        "parameters": {"type": "object", "properties": {}},
    }},
    {"type": "function", "function": {
        "name": "discard_changes",
        "description": "Drop every pending change, when the user says no or changes their mind.",
        "parameters": {"type": "object", "properties": {}},
    }},
]

PROMPT = """
Changing things for the user:
- You can change the monthly SIP amount, the target asset mix, the risk profile, which ONE fund an asset \
class's SIP goes into (sip_fund; reset: true goes back to splitting it across what they hold), and record a \
trade the user made (a buy or sell of a stock, or of a mutual fund they already hold). Use propose_change and reply \
with its `say` text as it is. Call apply_change only after they say yes in their next message, and reply with its \
`say` text as it is; if they say no, call discard_changes.
- Never write plan amounts or funds yourself when proposing or applying: they come only from `say` or my_plan. \
You can't set rupee amounts per fund, split a class across several funds, or drop a class from the plan; if the \
user asks for that, say so and offer what is possible (one fund per class, or a new target mix).
- Only these kinds of change exist. If the user asks for anything else (for example skipping a step or \
editing the plan directly), say plainly that you can't change that yet and \
what they can do instead; never propose a different change in its place. If propose_change says there is \
nothing to change, tell the user it is already set that way.
- When the user wants a different fund for a class but names none, call fund_options and offer the top few \
(name, 3-year return against the group median); propose sip_fund with the one they pick.
- Every buy in the plan is a multiple of ₹500 (many funds' SIP minimum), and the buys add up to the monthly \
SIP. If the user sees amounts that aren't, the plan they're looking at is from before this rounding: \
call my_plan for today's.
- Every fund in the plan is a mutual fund or an ETF. If the user calls one something else (a bond, a stock), say \
in a line what it is: for example, a debt fund is a mutual fund that holds bonds.
- Use my_plan when the user asks what to do this month or what their plan is."""


def _key(user: dict) -> str:
    return f"chat:pending:{user['id']}"  # hash: what the change is about -> {"change", "turn"}


def _slot(change: dict) -> str:
    """What a change is about; a newer proposal for the same thing replaces the older one."""
    if change["kind"] == "sip_fund":
        return f"sip_fund:{change['asset_class']}"
    if change["kind"] != "trade":
        return str(change["kind"])
    return f"trade:{change['portfolio_id']}:{change.get('ticker') or change.get('scheme_code')}"


async def my_plan(user: dict, db: Any) -> dict:
    from app.api.v1.portfolio import get_action_plan

    plan = await get_action_plan(user, db, None)
    return plan.model_dump(mode="json") | (
        {} if plan.monthly else {"note": "no monthly SIP saved yet, so the plan has no buys; it can be set here"})


FUND_OPTIONS = 5


async def fund_options(user: dict, db: Any, asset_class: str) -> dict:
    from app.services.fund_returns import (
        MAX_RANK_NAV_AGE,
        SUGGEST,
        by_group,
        fund_rank_date,
        peer_median,
    )

    group = SUGGEST.get(asset_class)
    if not group:
        return {"error": "asset_class must be equity, debt, gold or cash"}
    today = fund_rank_date()
    known = (await db.execute(select(MutualFund).where(
        MutualFund.returns_as_of == MutualFund.nav_date,
        MutualFund.nav_date.between(today - MAX_RANK_NAV_AGE, today)))).scalars().all()
    peers = by_group(known).get((group, "direct"), [])
    held = {f.scheme_code for p in (await db.execute(select(Portfolio).where(Portfolio.user_id == int(user["id"])))).scalars()
            for f in p.funds}
    in_plan = {s["code"] for s in (await my_plan(user, db))["steps"] if s["action"] == "buy"}
    best = sorted((f for f in peers if f.return_3y_pct is not None and f.scheme_code not in held
                   and str(f.scheme_code) not in in_plan), key=lambda f: -(f.return_3y_pct or 0))[:FUND_OPTIONS]
    if not best:
        return {"error": f"no {group} funds with a 3-year record yet"}
    found = peer_median(best[0], peers)
    return {"asset_class": asset_class, "group": f"{group} funds",
            "group_median_3y_pct": round(found[1], 2) if found else None,
            "options": [{"name": f.name, "return_3y_pct": f.return_3y_pct} for f in best]}


async def _portfolio(user: dict, db: Any, name: str | None) -> Portfolio | str:
    portfolios: list[Portfolio] = list(
        (await db.execute(select(Portfolio).where(Portfolio.user_id == int(user["id"])))).scalars().all())
    if not portfolios:
        return "the user has no portfolio yet; they can create one on the Portfolios page"
    if name:
        hits = [p for p in portfolios if name.strip().lower() in p.name.lower()]
        if len(hits) == 1:
            return hits[0]
    elif len(portfolios) == 1:
        return portfolios[0]
    return f"say which portfolio: {', '.join(p.name for p in portfolios)}"


async def _check_trade(args: dict, user: dict, db: Any) -> dict:
    from app.services.stock_lookup import get_or_track_stock

    side, qty = args.get("side"), float(args.get("quantity") or 0)
    if side not in ("buy", "sell") or qty <= 0:
        return {"error": "a trade needs side (buy or sell) and a quantity above 0"}
    pf = await _portfolio(user, db, args.get("portfolio"))
    if isinstance(pf, str):
        return {"error": pf}
    price = args.get("price")
    if args.get("fund"):
        want = str(args["fund"]).strip().lower()
        hits = [f for f in pf.funds if want in f.fund.name.lower()]
        if len(hits) != 1:
            names = "; ".join(f.fund.name for f in pf.funds) or "none"
            return {"error": f"name one fund held in {pf.name} (for a new fund, add it on the Portfolios "
                             f"page). Held: {names}"}
        f = hits[0]
        if side == "sell" and qty > f.units + 1e-9:
            return {"error": f"only {f.units:g} units of {f.fund.name} are held in {pf.name}"}
        price = float(price) if price else f.fund.nav
        return {"portfolio_id": pf.id, "portfolio": pf.name, "scheme_code": f.scheme_code, "name": f.fund.name,
                "side": side, "quantity": qty, "price": price, "held_before": f.units}
    if not args.get("ticker"):
        return {"error": "a trade needs a ticker (stock) or fund (held mutual fund name)"}
    stock = await get_or_track_stock(db, str(args["ticker"]))
    if stock is None:
        return {"error": f"{args['ticker']} is not a listed security; try find_ticker"}
    pos = next((p for p in pf.positions if p.ticker == stock.ticker), None)
    held = pos.shares if pos else 0.0
    if side == "sell" and qty > held + 1e-9:
        return {"error": f"only {held:g} shares of {stock.ticker} are held in {pf.name}"}
    price = float(price) if price else stock.price
    if not price or price <= 0:
        return {"error": f"no latest price for {stock.ticker}; ask the user what price they traded at"}
    return {"portfolio_id": pf.id, "portfolio": pf.name, "ticker": stock.ticker, "name": stock.name or stock.ticker,
            "side": side, "quantity": qty, "price": price, "held_before": held}


async def _find_fund(db: Any, user: dict, text: str) -> MutualFund | str:
    """The scheme the user means: every word in its name, a live NAV; one they hold, else the Direct Growth plan."""
    words = [w for w in text.replace("-", " ").split() if len(w) > 1]
    if not words:
        return "name the fund"
    q = select(MutualFund).where(MutualFund.nav_date >= date.today() - timedelta(days=30))
    for w in words:
        q = q.where(MutualFund.name.ilike(f"%{w}%"))
    hits: list[MutualFund] = list((await db.execute(q.limit(50))).scalars().all())
    phrase = " ".join(words).lower()  # "large cap" beats "Vision Large & Mid Cap" when both have every word
    hits = [f for f in hits if phrase in " ".join(f.name.replace("-", " ").lower().split())] or hits
    held = {f.scheme_code for p in (await db.execute(select(Portfolio).where(Portfolio.user_id == int(user["id"])))).scalars()
            for f in p.funds}
    for pick in ([f for f in hits if f.scheme_code in held],
                 [f for f in hits if "direct" in f.name.lower() and "growth" in f.name.lower()
                  and "idcw" not in f.name.lower() and "bonus" not in f.name.lower()]):
        if len(pick) == 1:
            return pick[0]
    if not hits:
        return f"no fund with a current NAV matches {text!r}"
    names = sorted({f.name for f in hits})[:6]
    return "more than one fund matches; ask which: " + "; ".join(names)


async def _check_sip_fund(args: dict, user: dict, db: Any) -> dict:
    from app.services.portfolio_balance import CLASSES, asset_class

    cls = args.get("asset_class")
    if cls not in CLASSES:
        return {"error": "asset_class must be equity, debt, gold or cash"}
    u = await db.get(User, int(user["id"]))
    current = (u.sip_funds or {}).get(cls)
    before = (await db.get(MutualFund, int(current))).name if current else None
    if args.get("reset"):
        if not current:
            return {"error": f"no fund is chosen for {cls}; the SIP is already split across what they hold"}
        return {"kind": "sip_fund", "asset_class": cls, "scheme_code": None, "name": None, "before": before}
    fund = await _find_fund(db, user, str(args.get("fund") or ""))
    if isinstance(fund, str):
        return {"error": fund}
    kind = asset_class(SimpleNamespace(name=fund.name, sector=fund.category))  # type: ignore[arg-type]
    if kind != cls:
        return {"error": f"{fund.name} is {'an' if kind[0] in 'aeiou' else 'a'} {kind} fund, not {cls}"}
    if current and int(current) == fund.scheme_code:
        return {"error": f"{fund.name} is already the {cls} fund; nothing to change"}
    return {"kind": "sip_fund", "asset_class": cls, "scheme_code": fund.scheme_code, "name": fund.name,
            "category": fund.category, "before": before}


async def _check(args: dict, user: dict, db: Any) -> dict:
    """The change as it would be saved, or {"error": ...}."""
    from app.api.v1.portfolio import TargetMix, get_target_mix

    kind = args.get("kind")
    if kind == "monthly_sip":
        amount = float(args.get("amount") or 0)
        if not 0 < amount <= 1e8:
            return {"error": "the monthly SIP must be above 0"}
        u = await db.get(User, int(user["id"]))
        if not (u and u.retirement_goal):
            return {"error": "the monthly SIP is saved with the retirement goal, and none is saved yet; "
                             "the user can set one on the Calculators page"}
        before = u.retirement_goal.get("monthly_now")
        if before is not None and abs(float(before) - amount) < 0.5:
            return {"error": f"the monthly SIP is already {amount:g}; nothing to change"}
        return {"kind": kind, "amount": amount, "before": before}
    if kind == "target_mix":
        current = await get_target_mix(user, db)
        try:
            mix = TargetMix(**{k: float(args.get(k) or 0) for k in ("equity", "debt", "gold", "cash")},
                            max_stock=current.max_stock, max_sector=current.max_sector)
        except ValidationError as e:
            return {"error": e.errors()[0]["msg"]}
        before = current.model_dump(include={"equity", "debt", "gold", "cash"})
        if not current.is_default and all(abs(getattr(mix, k) - v) < 0.01 for k, v in before.items()):
            return {"error": "the target mix is already exactly that; nothing to change"}
        return {"kind": kind, **mix.model_dump(exclude={"is_default", "basis"}), "before": before}
    if kind == "risk_profile":
        level = args.get("risk_level")
        if level not in ("Conservative", "Moderate", "Aggressive"):
            return {"error": "risk_level must be Conservative, Moderate or Aggressive"}
        tol = args.get("volatility_tolerance", user.get("volatility_tolerance"))
        horizon = args.get("horizon_months", user.get("investment_horizon"))
        horizon = int(horizon) if horizon is not None else None
        if tol is None or not 0 <= float(tol) <= 100 or (horizon is not None and horizon < 1):
            return {"error": "also give volatility_tolerance (0-100); horizon_months, if given, is 1 or more"}
        if (level, float(tol), horizon) == (user.get("risk_level"), float(user.get("volatility_tolerance") or -1),
                                            user.get("investment_horizon")):
            return {"error": "the risk profile is already exactly that; nothing to change"}
        return {"kind": kind, "risk_level": level, "volatility_tolerance": float(tol), "horizon_months": horizon,
                "before": {k: user.get(k) for k in ("risk_level", "volatility_tolerance", "investment_horizon")}}
    if kind == "sip_fund":
        return await _check_sip_fund(args, user, db)
    if kind == "trade":
        checked = await _check_trade(args, user, db)
        return checked if "error" in checked else {"kind": kind, **checked}
    return {"error": f"unknown kind: {kind}"}


async def propose_change(args: dict, user: dict, db: Any, redis: Any, turn: str) -> dict:
    change = await _check(args, user, db)
    await db.rollback()  # checking may have flushed a newly tracked stock; nothing is saved until apply
    if "error" in change:
        return change
    await redis.hset(_key(user), _slot(change), json.dumps({"change": change, "turn": turn}))
    await redis.expire(_key(user), PENDING_TTL)
    say = f"I'll change this: {describe(change)}."
    if change["kind"] == "sip_fund" and change["scheme_code"]:
        plan = await my_plan(user, db)
        if not any(st["action"] == "buy" and st.get("asset_class") == change["asset_class"] for st in plan["steps"]):
            say += (f" This month's SIP puts nothing into {change['asset_class']} (it's at or above its target), so "
                    "the plan won't show this fund until it does.")
    return {"change": change, "saved": False, "say": say + " Shall I go ahead?",
            "next": "send `say` as your reply; apply only after their yes"}


async def _apply(change: dict, user: dict, db: Any) -> None:
    from app.api.v1.audit import create_audit_log
    from app.services.stock_lookup import get_or_track_stock

    u = await db.get(User, int(user["id"]))
    kind = change["kind"]
    if kind == "monthly_sip":
        u.retirement_goal = {**u.retirement_goal, "monthly_now": change["amount"]}
    elif kind == "target_mix":
        u.target_mix = {k: change[k] for k in ("equity", "debt", "gold", "cash", "max_stock", "max_sector")}
    elif kind == "sip_fund":
        choices = {k: v for k, v in (u.sip_funds or {}).items() if k != change["asset_class"]}
        if change["scheme_code"]:
            choices[change["asset_class"]] = change["scheme_code"]
        u.sip_funds = choices or None
    elif kind == "risk_profile":
        u.risk_level, u.volatility_tolerance, u.investment_horizon = (
            change["risk_level"], change["volatility_tolerance"], change["horizon_months"])
        user.update(risk_level=u.risk_level, volatility_tolerance=u.volatility_tolerance,
                    investment_horizon=u.investment_horizon)  # the plan below reads the profile from here
    else:  # trade: holdings change by the quantity; a buy moves the average cost, a sell keeps it
        qty, price, sign = change["quantity"], change["price"], 1 if change["side"] == "buy" else -1
        if "scheme_code" in change:
            row = (await db.execute(select(PortfolioFund).where(
                PortfolioFund.portfolio_id == change["portfolio_id"],
                PortfolioFund.scheme_code == change["scheme_code"]))).scalar_one()
            if sign > 0:
                row.cost_basis = (row.units * row.cost_basis + qty * price) / (row.units + qty)
            row.units += sign * qty
            if row.units <= 1e-9:
                await db.delete(row)
        else:
            await get_or_track_stock(db, change["ticker"])  # the position's ticker must be a stocks row
            row = (await db.execute(select(PortfolioPosition).where(
                PortfolioPosition.portfolio_id == change["portfolio_id"],
                PortfolioPosition.ticker == change["ticker"]))).scalar_one_or_none()
            if row is None:
                row = PortfolioPosition(portfolio_id=change["portfolio_id"], ticker=change["ticker"],
                                        shares=0.0, cost_basis=0.0, weight=0.0)
                db.add(row)
            if sign > 0:
                row.cost_basis = (row.shares * row.cost_basis + qty * price) / (row.shares + qty)
            row.shares += sign * qty
            if row.shares <= 1e-9:
                await db.delete(row)
    await db.commit()  # expires u; the audit row uses the id from the user dict
    await create_audit_log(db, user_id=int(user["id"]), action="chat_change", entity=kind, data=change)


async def apply_change(user: dict, db: Any, redis: Any, turn: str) -> dict:
    pending = {slot: json.loads(raw) for slot, raw in (await redis.hgetall(_key(user))).items()}
    ready = {slot: p["change"] for slot, p in pending.items() if p["turn"] != turn}
    if not ready:
        return {"error": "not saved: nothing is pending from an earlier message. Propose the change, show it, "
                         "and wait for the user's reply" if not pending else
                         "not saved: the user hasn't confirmed yet. Show the change and wait for their reply"}
    saved, refused = [], []
    for slot, change in ready.items():
        await redis.hdel(_key(user), slot)
        if change["kind"] == "trade":  # re-check against holdings now: a sale can't exceed what's held
            recheck = await _check({**change, "fund": change.get("name") if "scheme_code" in change else None}, user, db)
            if "error" in recheck:
                await db.rollback()
                refused.append({"change": change, "error": recheck["error"]})
                continue
        await _apply(change, user, db)
        saved.append(change)
    plan = await my_plan(user, db)
    buys = [f"₹{st['amount']:,.0f} {st['name']}" for st in plan["steps"] if st["action"] == "buy"]
    say = "\n".join([f"Saved: {describe(c)}." for c in saved]
                    + [f"Not saved: {describe(r['change'])}: {r['error']}." for r in refused]
                    + [("This month's buys now: " + "; ".join(buys) + ".") if buys else "This month's plan has no buys."])
    return {"saved": saved, "not_saved": refused, "say": say, "plan_now": plan}


def describe(change: dict) -> str:
    """One line for the user: what a change does, from its saved fields only."""
    kind = change["kind"]
    if kind == "monthly_sip":
        was = f" (was ₹{float(change['before']):,.0f})" if change.get("before") is not None else ""
        return f"monthly SIP ₹{change['amount']:,.0f}{was}"
    if kind == "target_mix":
        return "target mix " + ", ".join(f"{k} {change[k]:g}%" for k in ("equity", "debt", "gold", "cash"))
    if kind == "risk_profile":
        return f"risk profile {change['risk_level']}"
    if kind == "sip_fund":
        if not change["scheme_code"]:
            return f"{change['asset_class']} SIP split across the {change['asset_class']} funds you hold again"
        return f"{change['asset_class']} SIP goes into {change['name']}"
    return (f"record a {change['side']} of {change['quantity']:g} {change.get('name') or change.get('ticker')} at "
            f"₹{change['price']:,.2f} in {change['portfolio']}")


async def discard_changes(user: dict, redis: Any) -> dict:
    dropped = await redis.hlen(_key(user))
    await redis.delete(_key(user))
    return {"discarded": dropped}
