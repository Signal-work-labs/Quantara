import { Link } from "react-router-dom"
import { Wallet } from "lucide-react"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Amount, Change, Stat } from "@/components/ui/data"
import { EmptyState } from "@/components/ui/feedback"
import { StackedBar } from "@/components/ui/meter"
import { useOtherAssets, usePortfolioBalance, usePortfolioUpdates } from "@/hooks/usePortfolios"
import { dayPct, money, sumTotals } from "@/lib/money"
import { quoteTime } from "@/hooks/useLiveQuote"
import { useSessionLabel } from "@/hooks/useDataHealth"

const MIX = [
    { key: "equity", label: "Equity", className: "bg-primary" },
    { key: "debt", label: "Debt", className: "bg-primary/45" },
    { key: "gold", label: "Gold", className: "bg-q-warning" },
    { key: "cash", label: "Cash", className: "bg-muted-foreground/50" },
] as const

const isoDay = (daysAhead: number) => new Date(Date.now() + daysAhead * 864e5).toISOString().slice(0, 10)

/** The dashboard's headline: what all your portfolios are worth now, today's move, the gain so far, and the asset mix
 *  against your target. */
export default function NetWorth() {
    const { data: portfolios, isLoading, isError, refetch } = usePortfolioUpdates()
    const { data: balance } = usePortfolioBalance("all")
    const totals = sumTotals((portfolios ?? []).map(p => p.performance.totals))
        .sort((a, b) => (a.currency === "INR" ? -1 : b.currency === "INR" ? 1 : 0))
    const day = useSessionLabel()
    const [main, ...others] = totals
    const { data: other } = useOtherAssets()
    const extra = typeof other?.total === "number" ? other.total : 0
    const invested = main?.currency === "INR" ? main.market_value : 0
    const now = isoDay(0), soon = isoDay(90)
    const maturing = (Array.isArray(other?.assets) ? other.assets : [])
        .filter(a => a.matures_on && a.matures_on >= now && a.matures_on <= soon).sort((a, b) => a.matures_on!.localeCompare(b.matures_on!))
    // Savings entered by hand join the mix by value: the portfolios' mix is % of their own value
    const mix = balance?.mix?.INR && extra > 0 && invested > 0
        ? Object.fromEntries(MIX.map(m => [m.key, ((balance.mix.INR[m.key] ?? 0) * invested / 100 + (other?.by_class?.[m.key] ?? 0)) / (invested + extra) * 100]))
        : balance?.mix?.INR
    const asOf = (portfolios ?? []).map(p => p.performance.prices_as_of).filter((t): t is string => !!t).sort().at(-1)
    const inr = (p: NonNullable<typeof portfolios>[number]) => p.performance.totals.find(t => t.currency === "INR")?.market_value ?? 0
    const split = (portfolios ?? []).filter(p => inr(p) > 0).map(p => ({ id: p.portfolio_id, name: p.name, value: inr(p) })).sort((a, b) => b.value - a.value)

    return (
        <Panel id="net-worth" info="Every portfolio at the latest prices, plus the other savings you have entered." title={`Your money${portfolios && portfolios.length > 1 ? ` · ${portfolios.length} portfolios` : ""}`} className="h-full"
            action={<Button asChild variant="link" size="xs"><Link to="/portfolios">All portfolios</Link></Button>}>
            {isLoading ? <PanelSkeleton rows={3} />
                : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load your portfolios.</PanelMessage>
                : !main ? (
                    <EmptyState icon={Wallet} title="Nothing valued yet" action={<Button asChild size="sm"><Link to="/portfolios">Add a portfolio</Link></Button>}>
                        Import your holdings from Kite, Coin or Groww to see what they're worth and what to do each month.
                    </EmptyState>
                ) : (
                    <div className="space-y-6 px-4 pb-5 pt-2">
                        <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
                            <Stat size="lg" label="Value now" value={<Amount value={main.market_value} currency={main.currency} />}
                                sub={<span className="inline-flex items-center gap-1.5"><Amount value={main.day_change} currency={main.currency} signed />
                                    <Change value={dayPct(main.market_value, main.day_change)} arrow /><span className="text-muted-foreground">{day === "Today" ? "today" : `on ${day}`}</span></span>} />
                            <Stat label="Gain or loss so far" value={<Amount value={main.unrealized_pnl} currency={main.currency} signed />} sub={<Change value={main.unrealized_pnl_pct} />} />
                            <Stat label="Invested" value={<Amount value={main.cost_value} currency={main.currency} />} />
                            {extra > 0 && invested > 0 && <Stat label="Net worth" value={<Amount value={invested + extra} />}
                                sub={<span className="text-muted-foreground">with <Link to="/portfolios#other-assets" className="underline">{money(extra, "INR")} in other savings</Link></span>} />}
                        </div>
                        {asOf && <p className="-mt-3 text-xs text-muted-foreground">Prices as of {quoteTime(asOf)}</p>}
                        {mix && (
                            <div className="space-y-1.5 border-t border-border pt-4">
                                <div className="flex items-baseline justify-between text-xs">
                                    <span className="font-medium text-muted-foreground">Mix</span>
                                    {balance?.target && <span className="text-muted-foreground">target {MIX.map(m => `${balance.target[m.key]}%`).join(" / ")}</span>}
                                </div>
                                <StackedBar label="Asset mix" segments={MIX.map(m => ({ label: m.label, pct: mix[m.key] ?? 0, className: m.className }))} />
                            </div>
                        )}
                        {maturing.length > 0 && (
                            <ul aria-label="Maturing soon" className="space-y-1.5 border-t border-border pt-4 text-sm">
                                {maturing.map(a => (
                                    <li key={a.id} className="flex justify-between gap-3">
                                        <Link to="/portfolios#other-assets" className="truncate text-foreground hover:text-primary">{a.name} matures</Link>
                                        <span className="shrink-0 text-muted-foreground">{new Date(a.matures_on!).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} · <Amount value={a.value} /></span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {split.length > 1 && (
                            <ul aria-label="Split across portfolios" className="space-y-1.5 border-t border-border pt-4 text-sm">
                                {split.map(s => (
                                    <li key={s.id} className="flex justify-between gap-3">
                                        <Link to={`/portfolios/${s.id}`} className="truncate text-foreground hover:text-primary">{s.name}</Link>
                                        <span className="shrink-0 text-muted-foreground"><Amount value={s.value} /> · {Math.round(s.value / main.market_value * 100)}%</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {others.map(t => (
                            <p key={t.currency} className="text-sm text-muted-foreground">
                                Plus <Amount value={t.market_value} currency={t.currency} /> in US stocks, <Amount value={t.day_change} currency={t.currency} signed /> {day === "Today" ? "today" : `on ${day}`}
                            </p>
                        ))}
                    </div>
                )}
        </Panel>
    )
}
