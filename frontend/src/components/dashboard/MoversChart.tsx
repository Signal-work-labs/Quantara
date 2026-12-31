import { Link } from "react-router-dom"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import StockBadge from "@/components/ui/StockBadge"
import { useMarketOverview, type Mover } from "@/hooks/useMarketOverview"
import { cleanTickerDisplay } from "@/lib/currency"
import { pct } from "@/lib/money"
import { cn } from "@/lib/utils"

function Bars({ title, rows, max }: { title: string; rows: Mover[]; max: number }) {
    if (rows.length === 0) return null
    return (
        <div>
            <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">{title}</h3>
            <ul className="space-y-1.5">
                {rows.map(m => (
                    <li key={m.ticker}>
                        <Link to={`/research/${m.ticker}`} className="group flex items-center gap-2 text-sm">
                            <StockBadge ticker={m.ticker} name={m.name} size="sm" />
                            <span className="w-24 shrink-0 truncate font-medium text-foreground group-hover:text-primary">{cleanTickerDisplay(m.ticker)}</span>
                            <span className="relative h-5 flex-1 overflow-hidden rounded bg-muted/60" aria-hidden="true">
                                <span className={cn("absolute inset-y-0 left-0 rounded", m.change_pct >= 0 ? "bg-q-risk-low/70" : "bg-q-risk-high/70")}
                                    style={{ width: `${Math.max(Math.abs(m.change_pct) / max * 100, 4)}%` }} />
                            </span>
                            <span className={cn("w-16 shrink-0 text-right tabular-nums font-medium", m.change_pct >= 0 ? "text-q-risk-low" : "text-q-risk-high")}>{pct(m.change_pct)}</span>
                        </Link>
                    </li>
                ))}
            </ul>
        </div>
    )
}

/** The day's five biggest risers and fallers as bars, longest for the biggest move. */
export default function MoversChart() {
    const { data, isLoading, isError, refetch } = useMarketOverview()
    const up = (data?.gainers ?? []).slice(0, 5), down = (data?.losers ?? []).slice(0, 5)
    const max = Math.max(...[...up, ...down].map(m => Math.abs(m.change_pct)), 1)
    return (
        <Panel id="movers-chart" title="Biggest moves" description="Tracked NSE stocks with at least ₹1 Cr traded"
            action={<Button asChild variant="link" size="xs"><Link to="/markets">All movers</Link></Button>}>
            {isLoading ? <PanelSkeleton rows={5} /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load the movers.</PanelMessage>
                : up.length + down.length === 0 ? <PanelMessage>No recent prices.</PanelMessage> : (
                    <div className="space-y-4 p-4 pt-2">
                        <Bars title="Up most" rows={up} max={max} />
                        <Bars title="Down most" rows={down} max={max} />
                    </div>
                )}
        </Panel>
    )
}
