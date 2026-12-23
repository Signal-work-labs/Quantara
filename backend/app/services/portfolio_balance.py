"""Balance check and rebalancing plan for one portfolio, against the user's target mix.

Flags: one company or sector over its limit, an asset mix drifted from target, holdings the app rates Avoid, and
stocks also held in another portfolio. The plan says what to sell and where to add to get back on target. Rules
of thumb, not advice.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import date
from typing import Literal, Protocol

from app.services.fund_holdings import norm_company
from app.services.tax_harvest import LTCG_RATE, STCG_RATE, Lot, Sale, sale_from

CLASSES = ("equity", "debt", "cash", "gold")
DRIFT_PCT = 5.0  # points off target before selling is worth the tax and trouble
# Starting points per risk profile until the user sets their own; equity stays under the profile's usual ceiling
DEFAULT_MIX = {
    "Conservative": {"equity": 50.0, "debt": 35.0, "cash": 10.0, "gold": 5.0},
    "Moderate": {"equity": 70.0, "debt": 20.0, "cash": 5.0, "gold": 5.0},
    "Aggressive": {"equity": 85.0, "debt": 5.0, "cash": 5.0, "gold": 5.0},
}
PROFILES = ("Conservative", "Moderate", "Aggressive")
SHORT_HORIZON_MONTHS = 36  # money needed within 3 years can't wait out a market fall

_CASH = re.compile(r"\b(liquid|overnight|money market|1d rate)\b", re.I)
_GOLD = re.compile(r"\bgold\b|\bsilver\b", re.I)
_NOT_GOLD = re.compile(r"\b(mining|equity)\b", re.I)  # a gold-mining fund owns shares
_DEBT = re.compile(r"\b(debt|gilt|bonds?|treasury|g-sec|sdl)\b", re.I)

AssetClass = Literal["equity", "debt", "cash", "gold"]


class Holding(Protocol):
    kind: str
    ticker: str
    name: str
    sector: str | None
    currency: str
    market_value: float | None
    unrealized_pnl: float | None


@dataclass
class Target:
    equity: float
    debt: float
    cash: float
    gold: float
    max_stock: float = 20.0  # one company, % of the portfolio
    max_sector: float = 35.0  # one sector, counting stocks inside funds
    is_default: bool = True
    basis: str | None = None  # for a default: whose starting point it is

    @classmethod
    def load(cls, saved: dict | None, risk_level: str | None, horizon_months: int | None = None) -> "Target":
        if saved:
            equity, debt, cash, gold, max_stock, max_sector = (float(saved[k]) for k in (*CLASSES, "max_stock", "max_sector"))
            return cls(equity, debt, cash, gold, max_stock, max_sector, is_default=False)
        profile = risk_level if risk_level in DEFAULT_MIX else "Moderate"
        basis = f"the starting point for a {profile} investor"
        if horizon_months and horizon_months < SHORT_HORIZON_MONTHS and profile != "Conservative":
            profile = PROFILES[PROFILES.index(profile) - 1]
            basis = (f"the {profile} starting point: one step more cautious than your {risk_level or 'Moderate'} profile, "
                     f"because you need the money within {horizon_months} months")
        mix = DEFAULT_MIX[profile]
        return cls(mix["equity"], mix["debt"], mix["cash"], mix["gold"], basis=basis)

    def share(self, cls_: str) -> float:
        return float(getattr(self, cls_))


@dataclass
class BalanceFlag:
    kind: Literal["stock", "sector", "mix", "verdict", "elsewhere", "overlap"]
    title: str
    detail: str
    currency: str
    ticker: str | None = None
    amount: float | None = None  # how much to sell to get back under the limit


@dataclass
class Trade:
    action: Literal["sell", "add"]
    asset_class: str
    amount: float
    currency: str
    ticker: str | None = None
    name: str | None = None
    reason: str = ""
    gain: float | None = None  # profit (or loss, negative) the sale realises, before tax
    # From the imported tradebook's buy dates, first in first out; None without one
    short_term_gain: float | None = None
    long_term_gain: float | None = None
    wait_until: date | None = None  # part of it turns long-term by then: waiting cuts the tax
    shares: int | None = None  # a sell of a listed stock or ETF: whole shares to sell, for the broker order


def shares_to_sell(h: Holding, amount: float) -> int | None:
    """Whole shares worth about `amount`: all of them when the whole holding goes; None for funds or unpriced."""
    price, held = getattr(h, "price", None), getattr(h, "shares", None)
    if h.kind != "stock" or not price or not held:
        return None
    if amount >= (h.market_value or 0) - 1:
        return int(held)
    return min(int(held), max(1, round(float(amount / price))))


def asset_class(h: Holding) -> AssetClass:
    text = f"{h.name} {h.sector or ''}"
    if _CASH.search(text):
        return "cash"
    if _GOLD.search(text) and not _NOT_GOLD.search(text):
        return "gold"
    if _DEBT.search(text):
        return "debt"
    return "equity"


def trim_to(value: float, total: float, cap_pct: float) -> float:
    """Amount to sell so `value` is `cap_pct` of what remains (the proceeds leave the portfolio)."""
    cap = cap_pct / 100
    return max(0.0, (value - cap * total) / (1 - cap)) if cap < 1 else 0.0


def _companies(group: Sequence[Holding]) -> list[Holding]:
    """Single companies; funds and ETFs are already spread across many."""
    return [h for h in group if h.kind == "stock" and h.sector != "ETF" and asset_class(h) == "equity"]


@dataclass
class FundLine:
    """One line of a fund's monthly portfolio."""

    name: str
    ticker: str | None  # listed Indian stock, when matched
    kind: str  # equity | debt | cash | gold | other
    weight: float  # % of the fund
    sector: str | None = None  # the app's sector name, as for directly held stocks


Look = dict[str, list[FundLine]]  # a fund holding's ticker (its scheme code) -> what the fund owns


def split(h: Holding, look: Look) -> dict[str, float]:
    """`h`'s value by asset class: a fund by what it owns when known (REITs and the like count as equity),
    anything else by its name. Liquid and gold funds go by name: they own T-bills or a gold ETF, not debt or equity."""
    by_name = asset_class(h)
    if by_name in ("cash", "gold"):
        return {by_name: h.market_value or 0.0}
    lines = look.get(h.ticker) if h.kind == "fund" else None
    weights = sum(line.weight for line in lines or [])
    if not lines or weights <= 0:
        return {asset_class(h): h.market_value or 0.0}
    out: dict[str, float] = {}
    for line in lines:
        c = line.kind if line.kind in CLASSES else "equity"
        out[c] = out.get(c, 0.0) + (h.market_value or 0.0) * line.weight / weights
    return out


OVERLAP_FLAG_PCT = 50.0  # two funds this alike: the second adds little spread
OVERLAP_SHOWN = 3  # shared stocks named per pair


@dataclass
class Overlap:
    a: Holding
    b: Holding
    pct: float  # % of each fund in the same stocks: the smaller weight of every stock both own, added up
    shared: list[str]  # the biggest of those stocks


def short_fund_name(name: str) -> str:
    """Without the plan and option: "Example Fund - Direct Plan - Growth" -> "Example Fund"."""
    return re.sub(r"\s*-\s*(direct|regular|growth|idcw)\b.*$", "", name, flags=re.I)


def overlap_flags(pairs: Sequence[Overlap]) -> list[BalanceFlag]:
    return [BalanceFlag(
        "overlap", f"{short_fund_name(o.a.name)} and {short_fund_name(o.b.name)} are {o.pct:g}% the same",
        f"Both own {', '.join(o.shared)} and more, so the second fund adds little spread. "
        "Adding new money to just one of them keeps the mix simpler.", "INR",
    ) for o in pairs if o.pct >= OVERLAP_FLAG_PCT]


def overlaps(funds: Sequence[Holding], look: Look) -> list[Overlap]:
    """Every pair of looked-through funds that own some of the same stocks, most alike first."""
    def stocks(h: Holding) -> dict[str, tuple[str, float]]:
        out: dict[str, tuple[str, float]] = {}
        for line in look.get(h.ticker, []):
            if line.kind == "equity":
                key = line.ticker or norm_company(line.name)
                out[key] = (line.name, out.get(key, ("", 0.0))[1] + line.weight)
        return out

    held = [(h, stocks(h)) for h in funds if h.ticker in look]
    pairs = []
    for i, (a, sa) in enumerate(held):
        for b, sb in held[i + 1:]:
            common = sorted(((min(sa[k][1], sb[k][1]), sa[k][0]) for k in sa.keys() & sb.keys()), reverse=True)
            if common:
                pairs.append(Overlap(a, b, round(sum(w for w, _ in common), 1), [n for _, n in common[:OVERLAP_SHOWN]]))
    return sorted(pairs, key=lambda o: -o.pct)


def primary_class(h: Holding, look: Look) -> str:
    parts = split(h, look)
    return max(parts, key=lambda c: parts[c])


@dataclass
class Exposure:
    """A company you own directly, through funds, or both."""

    name: str
    ticker: str | None
    direct: float
    via_funds: float
    funds: list[str]  # names of the funds holding it

    @property
    def total(self) -> float:
        return self.direct + self.via_funds


def exposures(group: Sequence[Holding], look: Look) -> list[Exposure]:
    """Every company held, directly or inside a fund, biggest first. A fund's stake counts at its share of the fund."""
    from app.services.fund_holdings import norm_company

    by: dict[str, Exposure] = {}
    for h in _companies(group):
        by[h.ticker] = Exposure(h.name, h.ticker, h.market_value or 0.0, 0.0, [])
    for h in group:
        lines = look.get(h.ticker) if h.kind == "fund" else None
        weights = sum(line.weight for line in lines or [])
        for line in lines or []:
            if line.kind != "equity" or weights <= 0:
                continue
            key = line.ticker or f"name:{norm_company(line.name)}"
            e = by.setdefault(key, Exposure(line.name, line.ticker, 0.0, 0.0, []))
            e.via_funds += (h.market_value or 0.0) * line.weight / weights
            if h.name not in e.funds:
                e.funds.append(h.name)
    return sorted(by.values(), key=lambda e: -e.total)


def sector_values(group: Sequence[Holding], look: Look) -> tuple[dict[str, float], dict[str, float]]:
    """Value per sector: in companies held directly, and inside funds (each fund's equity lines at its share)."""
    direct: dict[str, float] = {}
    in_funds: dict[str, float] = {}
    for h in _companies(group):
        if h.sector:
            direct[h.sector] = direct.get(h.sector, 0.0) + (h.market_value or 0)
    for h in group:
        lines = look.get(h.ticker) if h.kind == "fund" else None
        weights = sum(line.weight for line in lines or [])
        for line in lines or []:
            if line.kind == "equity" and line.sector and weights > 0:
                in_funds[line.sector] = in_funds.get(line.sector, 0.0) + (h.market_value or 0.0) * line.weight / weights
    return direct, in_funds


def _money(value: float, currency: str) -> str:
    return f"{'₹' if currency == 'INR' else '$'}{value:,.0f}"


def balance_flags(
    holdings: Sequence[Holding],
    verdicts: dict[str, str],
    elsewhere: dict[str, list[str]],
    target: Target,
    scope: str = "this portfolio",
    look: Look | None = None,
) -> tuple[list[BalanceFlag], dict[str, dict[str, float]]]:
    """Flags, most pressing first, and the asset mix (whole % by class) for each currency."""
    look = look or {}
    flags: list[BalanceFlag] = []
    mixes: dict[str, dict[str, float]] = {}
    for currency in sorted({h.currency for h in holdings}):
        group = [h for h in holdings if h.currency == currency and h.market_value]
        total = sum(h.market_value or 0.0 for h in group)
        if not total:
            continue
        mix: dict[str, float] = {}
        for h in group:
            for c, value in split(h, look).items():
                mix[c] = mix.get(c, 0.0) + value / total * 100
        mixes[currency] = {k: round(v) for k, v in mix.items()}  # whole %, as the flags quote it

        for e in exposures(group, look):
            pct = e.total / total * 100
            if pct <= target.max_stock:
                continue
            why = f"One company above {target.max_stock:.0f}% means a single bad result moves the whole portfolio."
            if not e.via_funds:
                flags.append(BalanceFlag(
                    "stock", f"{e.name} is {pct:.0f}% of {scope}",
                    f"{why} Selling this much brings it to {target.max_stock:.0f}%, or add new money elsewhere instead.",
                    currency, e.ticker, round(trim_to(e.direct, total, target.max_stock), 2)))
                continue
            via = (f"{_money(e.direct, currency)} directly and {_money(e.via_funds, currency)} through "
                   if e.direct else f"{_money(e.via_funds, currency)}, all through ")
            via += f"{len(e.funds)} fund{'s' if len(e.funds) > 1 else ''} ({', '.join(e.funds)})."
            flags.append(BalanceFlag(
                "stock", f"{e.name} is {pct:.0f}% of {scope}, counting your funds",
                f"{why} That's {via} "
                + (f"Selling this much of your direct shares brings it to {target.max_stock:.0f}%."
                   if e.direct else "Adding more to these funds adds to it."),
                currency, e.ticker,
                round(min(e.direct, trim_to(e.total, total, target.max_stock)), 2) if e.direct else None))

        direct, in_funds = sector_values(group, look)
        for sector in sorted(direct.keys() | in_funds.keys(), key=lambda k: -(direct.get(k, 0) + in_funds.get(k, 0))):
            mine, funds = direct.get(sector, 0.0), in_funds.get(sector, 0.0)
            pct = (mine + funds) / total * 100
            if pct <= target.max_sector:
                continue
            why = f"Stocks in one sector tend to fall together. Above {target.max_sector:.0f}%, new money is better spent elsewhere"
            if not funds:
                flags.append(BalanceFlag(
                    "sector", f"{sector} is {pct:.0f}% of {scope}", f"{why}, or trim this much from the sector.",
                    currency, None, round(trim_to(mine, total, target.max_sector), 2)))
                continue
            flags.append(BalanceFlag(
                "sector", f"{sector} is {pct:.0f}% of {scope}, counting your funds",
                f"{why}. That's {_money(mine, currency)} in stocks you hold and {_money(funds, currency)} through your funds"
                + (", so trimming this much of your own stocks brings it to the limit." if mine else "."),
                currency, None,
                round(min(mine, trim_to(mine + funds, total, target.max_sector)), 2) if mine else None))

        off = [c for c in CLASSES if abs(mixes[currency].get(c, 0) - target.share(c)) > DRIFT_PCT]
        if off:
            worst = max(off, key=lambda c: abs(mixes[currency].get(c, 0) - target.share(c)))
            flags.append(BalanceFlag(
                "mix", f"{worst.capitalize()} is {mixes[currency].get(worst, 0):.0f}%; your target is {target.share(worst):.0f}%",
                "Off target: " + ", ".join(f"{c} {mixes[currency].get(c, 0):.0f}% vs {target.share(c):.0f}%" for c in off)
                + ". The rebalancing plan below says what to move.",
                currency))

        for h in group:
            if verdicts.get(h.ticker) == "Avoid":
                flags.append(BalanceFlag(
                    "verdict", f"{h.name} is rated Avoid for your risk profile",
                    "Its research outlook, risk or signals no longer fit. Open the stock to see why.",
                    currency, h.ticker))
            if h.ticker in elsewhere:
                flags.append(BalanceFlag(
                    "elsewhere", f"{h.name} is also in {', '.join(elsewhere[h.ticker])}",
                    "Counted together, your exposure to it is larger than this portfolio alone shows.",
                    currency, h.ticker))
    return flags, mixes


def _sale(h: Holding, lots: dict[str, list[Lot]], amount: float, today: date) -> Sale | None:
    """What selling `amount` of `h` realises, from its tradebook lots; None when they don't cover the holding."""
    mine, price = lots.get(h.ticker), getattr(h, "price", None)
    shares = getattr(h, "shares", 0.0)
    if not mine or not price or sum(lot.quantity for lot in mine) < shares * 0.99:
        return None
    return sale_from(mine, amount / price, price, today)


def rebalance_plan(
    holdings: Sequence[Holding],
    target: Target,
    verdicts: dict[str, str],
    new_money: float = 0.0,
    currency: str = "INR",
    lots: dict[str, list[Lot]] | None = None,
    today: date | None = None,
    look: Look | None = None,
) -> list[Trade]:
    """Sells and adds that bring one currency's holdings to the target mix, new money going in first.

    Small drifts (under DRIFT_PCT) aren't sold, only topped up with new money. Within a class that is over target,
    sells go Avoid-rated first, then over the company limit, then by tax per rupee sold: losses (no tax, and they
    offset gains), then long-term gains (12.5%), then short-term ones (20%). With tradebook `lots` the tax comes
    from real buy dates; without, every gain is assumed short-term.
    """
    lots, today, look = lots or {}, today or date.today(), look or {}
    group = [h for h in holdings if h.currency == currency and h.market_value]
    held = sum(h.market_value or 0.0 for h in group)
    total = held + new_money
    if not total:
        return []
    # A fund's value counts by what it owns; selling it comes out of its main class
    current = {c: sum(split(h, look).get(c, 0.0) for h in group) for c in CLASSES}
    desired = {c: target.share(c) / 100 * total for c in CLASSES}
    over = {c: current[c] - desired[c] for c in CLASSES
            if current[c] - desired[c] > 0 and (current[c] - desired[c]) / total * 100 > DRIFT_PCT}
    under = {c: desired[c] - current[c] for c in CLASSES if desired[c] > current[c]}
    companies = _companies(group)

    def too_big(h: Holding) -> bool:
        return h in companies and (h.market_value or 0) / held * 100 > target.max_stock

    def tax_per_rupee(h: Holding) -> float:
        whole = _sale(h, lots, h.market_value or 0, today)
        tax = (whole.short_term * STCG_RATE + whole.long_term * LTCG_RATE if whole
               else (h.unrealized_pnl or 0) * STCG_RATE)
        return tax / (h.market_value or 1)

    trades: list[Trade] = []
    for c, excess in over.items():
        ranked = sorted((h for h in group if primary_class(h, look) == c),
                        key=lambda h: (verdicts.get(h.ticker) != "Avoid", not too_big(h), tax_per_rupee(h)))
        for h in ranked:
            if excess < 1:
                break
            amount = min(excess, h.market_value or 0)
            excess -= amount
            sale = _sale(h, lots, amount, today)
            gain = (sale.short_term + sale.long_term if sale
                    else (h.unrealized_pnl or 0) * amount / (h.market_value or 1) if h.unrealized_pnl is not None else None)
            reason = ("rated Avoid" if verdicts.get(h.ticker) == "Avoid"
                      else "over your company limit" if too_big(h)
                      else "at a loss, so no tax and it offsets gains" if (gain or 0) < 0
                      else "long-term gain, taxed at 12.5%" if sale and sale.short_term <= 0
                      else "short-term gain" if sale
                      else "smallest gain in this class")
            trades.append(Trade(
                "sell", c, round(amount), currency, h.ticker, h.name, reason, round(gain) if gain is not None else None,
                round(sale.short_term) if sale else None, round(sale.long_term) if sale else None,
                sale.wait_until if sale else None, shares_to_sell(h, amount)))

    available = new_money + sum(t.amount for t in trades)
    for c, amount in fill(under, target, available).items():
        if amount >= 1:
            trades.append(Trade("add", c, round(amount), currency, reason="below target" if c in under else "new money"))
    return trades


def fill(under: dict[str, float], target: Target, available: float) -> dict[str, float]:
    """`available` rupees by class: the gaps below target first (in proportion if it can't fill them all), then
    whatever is left at the target weights."""
    need = sum(under.values())
    return {c: (under.get(c, 0.0) * min(1.0, available / need) if need else 0.0)
            + max(0.0, available - need) * target.share(c) / 100 for c in CLASSES}


SIP_STEP = 500  # each month's buys in multiples of this: many funds' SIP minimum


def round_to_step(amounts: Sequence[float], step: float = SIP_STEP) -> list[float]:
    """Each amount to a multiple of `step`, keeping the total (itself to the nearest step): the spare steps go to
    the amounts that lost the most in rounding down."""
    floors = [int(a // step) for a in amounts]
    spare = round(sum(amounts) / step) - sum(floors)
    for i in sorted(range(len(amounts)), key=lambda i: floors[i] - amounts[i] / step)[:max(spare, 0)]:
        floors[i] += 1
    return [f * step for f in floors]


RETIREMENT_EQUITY = 30.0  # equity share to arrive at on the day you retire
GLIDE_YEARS = 10  # start moving from equity to debt this many years out


def glide(target: Target, years: float) -> Target:
    """`target` with equity stepping down to RETIREMENT_EQUITY over the last GLIDE_YEARS before retiring; the
    difference goes to debt."""
    end = min(target.equity, RETIREMENT_EQUITY)
    equity = target.equity if years >= GLIDE_YEARS else round(end + (target.equity - end) * max(years, 0) / GLIDE_YEARS, 1)
    return replace(target, equity=equity, debt=target.debt + target.equity - equity)


@dataclass
class TrackRecord:
    return_pct: float  # a year (stocks) or 3 years (funds, else 1), compound per year
    peer_median: float
    years: int
    peers: str  # who it's compared with, e.g. "flexi cap funds" or "Banks stocks"

    @property
    def lagging(self) -> bool:
        return self.return_pct < self.peer_median


@dataclass
class SipPick:
    kind: str  # stock or fund
    code: str  # ticker, or a fund's scheme code
    name: str
    amount: float
    record: TrackRecord | None  # None: no track record to judge it by, so it isn't held back


@dataclass
class SipLine:
    asset_class: str
    target_pct: float
    amount: float  # this month's SIP into the class
    picks: list[SipPick]  # what you hold in the class that keeps up with its peers, and its share
    skipped: list[SipPick]  # held but lagging its peers: no new money
    needs_fund: bool  # no fund in the class keeping up: worth adding one


def sip_plan(holdings: Sequence[Holding], target: Target, monthly: float, look: Look,
             records: dict[str, TrackRecord] | None = None) -> list[SipLine]:
    """Where a monthly SIP goes: classes below `target` first, then the target weights; each class split by value
    across the rupee stocks and funds you hold in it, leaving out those that lag their peers."""
    records = records or {}
    group = [h for h in holdings if h.currency == "INR" and h.market_value]
    current = {c: sum(split(h, look).get(c, 0.0) for h in group) for c in CLASSES}
    total = sum(current.values()) + monthly
    under = {c: target.share(c) / 100 * total - current[c] for c in CLASSES if target.share(c) / 100 * total > current[c]}
    lines = []
    for c, amount in fill(under, target, monthly).items():
        if not target.share(c) and amount < 1:
            continue
        mine = [h for h in group if primary_class(h, look) == c]
        good = [h for h in mine if not ((r := records.get(h.ticker)) and r.lagging)]
        value = sum(h.market_value or 0.0 for h in good)
        lines.append(SipLine(
            c, target.share(c), round(amount),
            [SipPick(h.kind, h.ticker, h.name, round(amount * (h.market_value or 0.0) / value), records.get(h.ticker))
             for h in good],
            [SipPick(h.kind, h.ticker, h.name, 0, records.get(h.ticker)) for h in mine if h not in good],
            not any(h.kind == "fund" for h in good),
        ))
    return lines


NEAR_LIMIT_PTS = 5.0  # a sector this close to its limit: a sizeable buy would pass it


@dataclass
class StockFit:
    """One stock against what the user already owns, in that stock's currency, counting what their funds hold."""

    held: bool  # shares in any portfolio
    direct: float
    via_funds: float
    stock_pct: float | None  # None: nothing priced is held in that currency
    sector: str | None
    sector_pct: float | None
    max_stock: float
    max_sector: float
    currency: str = "INR"


def stock_fit(holdings: Sequence[Holding], look: Look, target: Target, ticker: str, sector: str | None,
              currency: str) -> StockFit:
    symbol = ticker.upper().split(".")[0]  # funds list the NSE ticker; the page may show the BSE one
    held = any(h.kind == "stock" and h.ticker.upper() == ticker.upper() for h in holdings)
    group = [h for h in holdings if h.currency == currency and h.market_value]
    total = sum(h.market_value or 0.0 for h in group)
    mine = [e for e in exposures(group, look) if e.ticker and e.ticker.upper().split(".")[0] == symbol]
    direct, via = sum(e.direct for e in mine), sum(e.via_funds for e in mine)
    in_sector = None
    if sector and total:
        d, f = sector_values(group, look)
        in_sector = round((d.get(sector, 0.0) + f.get(sector, 0.0)) / total * 100, 1)
    return StockFit(held, round(direct, 2), round(via, 2), round((direct + via) / total * 100, 1) if total else None,
                    sector, in_sector, target.max_stock, target.max_sector, currency)


def stance(verdict: str, from_numbers: bool, fit: StockFit) -> tuple[str, str] | None:
    """What the verdict means for this user: a short action and why, given whether they own the stock and how
    crowded its company and sector already are against their own limits. Rules of thumb, not advice."""
    if verdict not in ("Buy", "Hold", "Avoid"):
        return None
    over_stock = fit.stock_pct is not None and fit.stock_pct > fit.max_stock
    over_sector = fit.sector_pct is not None and fit.sector_pct > fit.max_sector
    near_sector = not over_sector and fit.sector_pct is not None and fit.sector_pct > fit.max_sector - NEAR_LIMIT_PTS
    sector_line = f"{fit.sector} is {fit.sector_pct:g}% of your portfolio" if fit.sector_pct is not None else ""
    if fit.held:
        if verdict == "Buy":
            if over_stock:
                return "Keep, don't add", (f"It's already {fit.stock_pct:g}% of your portfolio, above your "
                                           f"{fit.max_stock:g}% limit for one company.")
            if over_sector:
                return "Keep, add elsewhere", (f"Still rated Buy, but {sector_line}, above your {fit.max_sector:g}% "
                                               "sector limit, so new money spreads risk better elsewhere.")
            return "Keep; adding fits", ("Still rated Buy for your profile, and a top-up stays within your limits"
                                         + (f", though {sector_line}, close to your {fit.max_sector:g}% limit." if near_sector else "."))
        if verdict == "Hold":
            if over_stock:
                return "Keep, maybe trim", (f"Rated Hold, and at {fit.stock_pct:g}% of your portfolio it's above your "
                                            f"{fit.max_stock:g}% one-company limit; the Balance page shows how much to trim.")
            return "Keep holding", "Rated Hold: nothing here says sell, and not a strong enough case to add more."
        if from_numbers:
            return "Worth a review", ("Its numbers look weak. On their own that isn't a reason to sell; "
                                      "check the cons above against why you bought it.")
        return "Review it", "Rated Avoid: the research, risk or signals no longer back holding it. Check the reasons above."
    funds = f" You already own about {_money(fit.via_funds, fit.currency)} of it through your funds." if fit.via_funds else ""
    if verdict == "Buy":
        if over_sector:
            return "Crowded sector", (f"Rated Buy, but {sector_line}, above your {fit.max_sector:g}% limit; "
                                      "buying it adds to that." + funds)
        if near_sector:
            return "Buy, mind the sector", (f"Rated Buy. {sector_line}, close to your {fit.max_sector:g}% limit, "
                                            "so keep the amount modest." + funds)
        return "Candidate to buy", ("Rated Buy for your profile" + (f", and {sector_line}." if sector_line else ".") + funds)
    if verdict == "Hold":
        return "No rush to buy", "Rated Hold: not a strong enough case to start a position now." + funds
    if from_numbers:
        return "Leave it for now", "Its numbers look weak, so there's no case to start a position." + funds
    return "Leave it out", "Rated Avoid for your risk profile right now." + funds
