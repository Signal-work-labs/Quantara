"""What stands out about a stock: plain-English lines from its own figures against its peers' medians.

Peers are its industry (Yahoo's) in the same market, or its sector when the industry is too small.

Rules only, no model: each line says the figure and what it was compared with, so it can be checked.
"""

from dataclasses import dataclass
from statistics import median
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.stock import Stock

FIELDS = ("pe_ratio", "roe_pct", "revenue_cagr_3y_pct", "profit_margin_pct", "dividend_yield_pct")
MIN_PEERS = 5
FINANCIALS = "Financials"  # lenders borrow to lend: debt/equity says nothing about risk there


@dataclass
class Line:
    title: str
    message: str
    mood: Literal["positive", "negative"]


def _indian(ticker: str) -> bool:
    return ticker.endswith((".NS", ".BO"))


# Tiny companies (SME listings, micro caps) drag every median down: compared only with companies at least this big
MIN_CAP = {True: 5e9, False: 3e8}  # Indian: ₹500 Cr; elsewhere: $300M (Yahoo gives market cap in the listing currency)


@dataclass
class Peers:
    name: str  # "Tobacco", or "Consumer Staples" when the industry has too few
    kind: Literal["industry", "sector"]
    medians: dict[str, float]


async def peer_stocks(db: AsyncSession, stock: Stock) -> tuple[str, Literal["industry", "sector"], list[Stock]] | None:
    """The stock's industry in its own market (Indian or not), or its sector when the industry has under MIN_PEERS
    companies of MIN_CAP: (group name, which it is, its companies other than the stock)."""
    indian = _indian(stock.ticker)
    for kind, name in (("industry", stock.industry), ("sector", stock.sector)):
        if not name:
            continue
        rows = (await db.execute(select(Stock).where(
            getattr(Stock, kind) == name, Stock.ticker != stock.ticker, Stock.market_cap >= MIN_CAP[indian]))).scalars().all()
        peers = [r for r in rows if _indian(r.ticker) == indian]
        if len(peers) >= MIN_PEERS:
            return name, kind, peers  # type: ignore[return-value]
    return None


def medians(peers: list[Stock]) -> dict[str, float]:
    """Median of each figure; a figure with under MIN_PEERS values is left out."""
    out = {}
    for field in FIELDS:
        # P/E: losses have none; yield: most stocks pay nothing, so compare with the payers
        values = [v for r in peers if (v := getattr(r, field)) is not None
                  and (field not in ("pe_ratio", "dividend_yield_pct") or v > 0)]
        if len(values) >= MIN_PEERS:
            out[field] = median(values)
    return out


async def peer_medians(db: AsyncSession, stock: Stock) -> Peers | None:
    group = await peer_stocks(db, stock)
    return Peers(group[0], group[1], medians(group[2])) if group else None


def _pct(v: float) -> str:
    return f"{v:.1f}%"


def commentary(stock: Stock, peers: Peers | None) -> list[Line]:
    """The lines worth saying, most telling first; a figure close to its peers' median says nothing and is left out."""
    lines: list[Line] = []
    medians = peers.medians if peers else {}
    group, its = (peers.name, f"{peers.name} peers") if peers else ("its peers", "its peers")  # the name the Peers table shows

    growth, peer_growth = stock.revenue_cagr_3y_pct, medians.get("revenue_cagr_3y_pct")
    if growth is not None and peer_growth is not None and abs(growth - peer_growth) >= 3:
        faster = growth > peer_growth
        lines.append(Line(f"{'Faster' if faster else 'Slower'} revenue growth than {its}",
                          f"Revenue grew {_pct(growth)} a year over 3 years, against a median of {_pct(peer_growth)} in {group}.",
                          "positive" if faster else "negative"))
    profit_growth = stock.profit_cagr_3y_pct
    if growth is not None and profit_growth is not None and abs(profit_growth - growth) >= 3:
        wider = profit_growth > growth
        lines.append(Line("Profit growing faster than revenue" if wider else "Profit growing slower than revenue",
                          f"Over 3 years profit grew {_pct(profit_growth)} a year and revenue {_pct(growth)}: "
                          f"margins have {'widened' if wider else 'narrowed'}.",
                          "positive" if wider else "negative"))

    roe, peer_roe = stock.roe_pct, medians.get("roe_pct")
    if roe is not None and peer_roe is not None and abs(roe - peer_roe) >= 3:
        higher = roe > peer_roe
        lines.append(Line(f"{'Higher' if higher else 'Lower'} return on equity than {its}",
                          f"It earns {_pct(roe)} a year on shareholders' money, against a median of {_pct(peer_roe)} in {group}.",
                          "positive" if higher else "negative"))

    margin, peer_margin = stock.profit_margin_pct, medians.get("profit_margin_pct")
    if margin is not None and peer_margin is not None and abs(margin - peer_margin) >= 3:
        higher = margin > peer_margin
        lines.append(Line(f"{'Wider' if higher else 'Thinner'} profit margin than {its}",
                          f"It keeps {_pct(margin)} of revenue as profit, against a median of {_pct(peer_margin)} in {group}.",
                          "positive" if higher else "negative"))

    de = stock.debt_to_equity
    if de is not None and stock.sector != FINANCIALS:
        if de >= 1.5:
            lines.append(Line("Heavy borrowing", f"It owes {de:.1f} times its shareholders' equity.", "negative"))
        elif de <= 0.1:
            lines.append(Line("Almost no debt", f"Borrowings are {de:.2f} times equity.", "positive"))

    pe, peer_pe = stock.pe_ratio, medians.get("pe_ratio")
    if pe is not None and pe > 0 and peer_pe:
        gap = (pe / peer_pe - 1) * 100
        if abs(gap) >= 25:
            cheaper = gap < 0
            lines.append(Line(f"{'Cheaper' if cheaper else 'Pricier'} than {its}",
                              f"P/E of {pe:.1f} against a median of {peer_pe:.1f} in {group}: {abs(gap):.0f}% "
                              f"{'below' if cheaper else 'above'}.", "positive" if cheaper else "negative"))
    elif pe is None and stock.profit_margin_pct is not None and stock.profit_margin_pct < 0:
        lines.append(Line("Loss-making", "The last four quarters add up to a loss, so it has no P/E.", "negative"))

    change = stock.promoter_change_pp
    if change is not None and abs(change) >= 1:
        bought = change > 0
        lines.append(Line(f"Promoters {'raised' if bought else 'cut'} their stake",
                          f"Promoter holding {'rose' if bought else 'fell'} {abs(change):.1f} points in the last quarter"
                          + (f", to {stock.promoter_pct:.1f}%." if stock.promoter_pct is not None else "."),
                          "positive" if bought else "negative"))

    dy, peer_dy = stock.dividend_yield_pct, medians.get("dividend_yield_pct")
    if dy is not None and peer_dy is not None and dy >= 2 * peer_dy and dy >= 2:
        lines.append(Line("High dividend yield", f"It paid {_pct(dy)} of its price in dividends over the last year, "
                          f"against a median of {_pct(peer_dy)} among dividend payers in {group}.", "positive"))
    return lines
