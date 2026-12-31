import { useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { ArrowLeft, Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tip } from "@/components/ui/tooltip"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { cn, timeAgo } from "@/lib/utils"
import BalanceCheck from "@/components/BalanceCheck"
import TradebookPanel from "@/components/TradebookPanel"
import ValueHistoryCard from "@/components/ValueHistoryCard"
import { staleNav } from "@/lib/format"
import { cleanTickerDisplay } from "@/lib/currency"
import { usePortfolioPerformance, usePortfolios, type CurrencyTotals, type HoldingPerformance } from "@/hooks/usePortfolios"
import { dayPct, money, price, pct, tone } from "@/lib/money"
import { useSessionLabel } from "@/hooks/useDataHealth"
import Donut from "@/components/ui/Donut"
import StockBadge from "@/components/ui/StockBadge"

function Kpi({ label, value, sub, className }: { label: string; value: string; sub?: string; className?: string }) {
    return (
        <div className="rounded-xl border border-border bg-card p-4">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className={cn("font-display text-2xl font-semibold tabular-nums text-foreground whitespace-nowrap", className)}>{value}</dd>
            {sub && <dd className={cn("tabular-nums text-xs text-muted-foreground", className)}>{sub}</dd>}
        </div>
    )
}

/** One currency's totals as cards: value, what was put in, gain or loss so far, and today. */
function Totals({ t, holdings }: { t: CurrencyTotals; holdings: number }) {
    const day = useSessionLabel()
    return (
        <section aria-labelledby={`totals-${t.currency}`} className="space-y-2">
            <h2 id={`totals-${t.currency}`} className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{t.currency} holdings</h2>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Kpi label="Value now" value={money(t.market_value, t.currency)} sub={`${holdings} holding${holdings === 1 ? "" : "s"}`} />
                <Kpi label="Invested" value={money(t.cost_value, t.currency)} sub="At average cost" />
                <Kpi label="Gain or loss so far" value={money(t.unrealized_pnl, t.currency, true)} sub={pct(t.unrealized_pnl_pct)} className={tone(t.unrealized_pnl)} />
                <Kpi label={day} value={money(t.day_change, t.currency, true)} sub={pct(dayPct(t.market_value, t.day_change))} className={tone(t.day_change)} />
            </dl>
        </section>
    )
}

/** Where the money sits: by sector, and by stocks against funds when the portfolio holds both. */
function Sectors({ t, holdings }: { t: CurrencyTotals; holdings: HoldingPerformance[] }) {
    const sectors = Object.entries(t.sector_allocation ?? {}).map(([name, share]) => ({ name, share }))
    const mine = holdings.filter(h => h.currency === t.currency && h.market_value)
    const total = mine.reduce((s, h) => s + (h.market_value ?? 0), 0)
    const kinds = total > 0 ? (["stock", "fund"] as const).map(kind => ({
        name: kind === "fund" ? "Mutual funds" : "Stocks",
        share: (mine.filter(h => h.kind === kind).reduce((s, h) => s + (h.market_value ?? 0), 0) / total) * 100,
    })).filter(k => k.share > 0) : []
    if (sectors.length === 0 && kinds.length < 2) return null
    const usd = t.currency === "USD" ? " (USD)" : ""
    return (
        <>
            {kinds.length > 1 && (
                <Panel id={`kinds-${t.currency}`} info="Share of the portfolio's value in stocks and in mutual funds, at the latest prices." title={`Stocks and funds${usd}`}>
                    <Donut label="Share of value in stocks and in mutual funds" segments={kinds} />
                </Panel>
            )}
            {sectors.length > 0 && (
                <Panel id={`sectors-${t.currency}`} info="Share of the portfolio's value in each sector, at the latest prices." title={`By sector${usd}`}>
                    <Donut label="Share of value in each sector" segments={sectors} />
                </Panel>
            )}
        </>
    )
}

type SortKey = "name" | "value" | "today" | "gain"
// Columns, and the sort each header offers (null: not sortable)
const COLUMNS: [string, SortKey | null][] = [["Holding", "name"], ["Shares / units", null], ["Avg cost", null], ["Price / NAV", null],
    ["Value", "value"], ["Weight", null], ["Today", "today"], ["Gain or loss", "gain"]]
const SORT_VALUE: Record<SortKey, (h: HoldingPerformance) => number | string | null> = {
    name: h => h.name || h.ticker,
    value: h => h.market_value,
    today: h => dayPct(h.market_value, h.day_change),
    gain: h => h.unrealized_pnl_pct,
}

/** Holdings in the chosen order; unknown values (no price, no cost) always last. */
function sortHoldings(holdings: HoldingPerformance[], key: SortKey, ascending: boolean) {
    return [...holdings].sort((a, b) => {
        const x = SORT_VALUE[key](a), y = SORT_VALUE[key](b)
        if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1
        const order = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number)
        return ascending ? order : -order
    })
}

export default function PortfolioDetail() {
    const day = useSessionLabel()
    const id = Number(useParams().id)
    const navigate = useNavigate()
    const { data: portfolios = [] } = usePortfolios()
    const portfolio = portfolios.find(p => p.id === id)
    const { data: perf, isLoading, isError, refetch } = usePortfolioPerformance(id)
    // Worst first: what's losing money is what needs a look
    const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: "gain", ascending: true })
    const staleFunds = perf?.holdings.filter(h => h.kind === "fund" && staleNav(h.price_date)).length ?? 0
    const sortBy = (key: SortKey) => setSort(s => ({ key, ascending: s.key === key ? !s.ascending : key === "name" || key === "gain" || key === "today" }))

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <Button asChild variant="ghost" size="sm" className="-ml-2 text-muted-foreground"><Link to="/portfolios"><ArrowLeft aria-hidden="true" />All portfolios</Link></Button>
            <PageHeader info="Gain or loss is today's value minus what you paid. Prices are the latest Quantara has; the line above says how fresh they are."
                title={portfolio?.name ?? "Portfolio"}
                description={perf?.prices_as_of ? `Value and gain or loss at prices from ${timeAgo(perf.prices_as_of)}.` : "Value and gain or loss of each holding."}
                actions={<>
                    <Button asChild variant="outline"><Link to="/tax">Tax harvesting</Link></Button>
                    <Button onClick={() => navigate(`/simulation?portfolio=${id}`)} ><Play aria-hidden="true" />Simulate</Button>
                </>}
            />

            {isLoading ? <Panel id="holdings" title="Holdings"><PanelSkeleton rows={5} /></Panel>
                : isError ? <Notice tone="error" onRetry={() => void refetch()}>Couldn't load this portfolio.</Notice>
                : perf && perf.holdings.length === 0 ? (
                    <Panel id="holdings" title="Holdings">
                        <EmptyState title="No share counts yet" action={<Button asChild variant="outline" size="sm"><Link to="/portfolios">Edit portfolios</Link></Button>}>
                            Add shares and average cost to the portfolio to see its value and gain or loss.
                        </EmptyState>
                    </Panel>
                ) : perf && (
                    <>
                        {perf.totals.map(t => <Totals key={t.currency} t={t} holdings={perf.holdings.filter(h => h.currency === t.currency).length} />)}
                        {staleFunds > 0 && (
                            <Notice tone="warning">
                                {staleFunds} fund{staleFunds === 1 ? " is" : "s are"} valued at an earlier day's NAV; the date is under Today for each.
                                AMFI publishes each day's NAVs in the evening.
                            </Notice>
                        )}
                        <Panel id="holdings" title={`${perf.holdings.length} holding${perf.holdings.length === 1 ? "" : "s"}`}
                            description={perf.weight_only_tickers.length > 0 ? `${perf.weight_only_tickers.join(", ")} ${perf.weight_only_tickers.length === 1 ? "has" : "have"} no share count, so ${perf.weight_only_tickers.length === 1 ? "it isn't" : "they aren't"} valued. Edit the portfolio to add one.` : undefined}>
                            <Table>
                                <THead><tr>
                                    {COLUMNS.map(([h, key], i) => (
                                        <Th key={h} sticky={i === 0} numeric={i > 0} className="whitespace-nowrap"
                                            sort={key ? (sort.key === key ? (sort.ascending ? "asc" : "desc") : null) : undefined} onSort={key ? () => sortBy(key) : undefined}>{key === "today" ? day : h === "Weight"
                                                ? <Tip label="Share of this portfolio's value in the holding's currency"><span className="underline decoration-dotted underline-offset-4">{h}</span></Tip> : h}</Th>
                                    ))}
                                </tr></THead>
                                <TBody>
                                    {sortHoldings(perf.holdings, sort.key, sort.ascending).map(h => (
                                        <Tr key={`${h.kind}-${h.ticker}`}>
                                            <Td sticky rowHeader>
                                                <span className="flex items-center gap-3">
                                                <StockBadge ticker={h.ticker} name={h.name} className="hidden sm:inline-flex" />
                                                <span className="min-w-0">
                                                {h.kind === "fund" ? (
                                                    <span className="font-display font-semibold text-foreground">{h.name}</span>
                                                ) : (
                                                    <Link to={`/research/${h.ticker}`} className="font-display font-semibold text-foreground hover:text-primary">{h.name || cleanTickerDisplay(h.ticker)}</Link>
                                                )}
                                                <span className="block tabular-nums text-xs text-muted-foreground">
                                                    {h.kind === "fund" ? `AMFI · Mutual fund${h.sector ? ` · ${h.sector}` : ""}` : `${cleanTickerDisplay(h.ticker)}${h.sector ? ` · ${h.sector}` : ""}`}
                                                </span>
                                                </span>
                                                </span>
                                            </Td>
                                            <Td numeric>{h.shares.toLocaleString()}</Td>
                                            <Td numeric>{h.avg_cost ? price(h.avg_cost, h.currency) : "—"}</Td>
                                            <Td numeric>{price(h.price, h.currency)}</Td>
                                            <Td numeric className="font-medium">{money(h.market_value, h.currency)}</Td>
                                            <Td numeric>{h.weight_by_value === null ? "—" : `${h.weight_by_value.toFixed(1)}%`}</Td>
                                            <Td numeric className={cn("whitespace-nowrap", tone(h.day_change))}>
                                                {money(h.day_change, h.currency, true)}
                                                <span className="block text-xs">{pct(dayPct(h.market_value, h.day_change))}</span>
                                                {staleNav(h.price_date) && <span className="block text-[11px] font-sans text-muted-foreground">{staleNav(h.price_date)}</span>}
                                            </Td>
                                            <Td numeric className={cn("whitespace-nowrap", tone(h.unrealized_pnl))}>
                                                {money(h.unrealized_pnl, h.currency, true)}
                                                <span className="block text-xs">{pct(h.unrealized_pnl_pct)}</span>
                                            </Td>
                                        </Tr>
                                    ))}
                                </TBody>
                            </Table>
                        </Panel>
                        {perf.totals.length > 0 && (
                            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
                                <div className="lg:col-span-2"><ValueHistoryCard portfolioId={Number(id)} /></div>
                                <div className="space-y-6">{perf.totals.map(t => <Sectors key={t.currency} t={t} holdings={perf.holdings} />)}</div>
                            </div>
                        )}
                        {perf.totals.length > 0 && <BalanceCheck id={id} />}
                        <TradebookPanel id={id} />
                    </>
                )}
        </div>
    )
}
