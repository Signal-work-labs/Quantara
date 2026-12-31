import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { useMarketOverview } from "@/hooks/useMarketOverview"
import { useSessionLabel } from "@/hooks/useDataHealth"
import { cn } from "@/lib/utils"

const crore = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`

/** Half-ring gauge: the share of stocks that rose, from all down (left) to all up (right). */
function Gauge({ up }: { up: number }) {
    const angle = Math.PI * (1 - up)  // 180° is all down, 0° all up
    const x = 50 + 40 * Math.cos(angle), y = 50 - 40 * Math.sin(angle)
    return (
        <svg viewBox="0 0 100 56" className="w-full max-w-[220px]" aria-hidden="true">
            <path d="M10 50 A40 40 0 0 1 90 50" fill="none" stroke="hsl(var(--q-risk) / 0.25)" strokeWidth={9} strokeLinecap="round" />
            <path d={`M10 50 A40 40 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`} fill="none" stroke="hsl(var(--q-positive))" strokeWidth={9} strokeLinecap="round" />
            <circle cx={x} cy={y} r={5} fill="hsl(var(--card))" stroke="hsl(var(--foreground))" strokeWidth={1.5} />
        </svg>
    )
}

/** The mood of the market: how broad the move is, and whether big institutions bought or sold. */
export default function MarketPulse() {
    const { data, isLoading, isError, refetch } = useMarketOverview()
    const day = useSessionLabel()
    const b = data?.breadth
    const total = b ? b.advances + b.declines + b.unchanged : 0
    const up = total ? b!.advances / total : 0
    const flows = (data?.flows ?? []).filter(f => f.net != null)
    const maxFlow = Math.max(...flows.map(f => Math.abs(f.net!)), 1)
    const mood = up >= 0.6 ? "Broad rally" : up >= 0.5 ? "More up than down" : up >= 0.4 ? "More down than up" : "Broad sell-off"
    return (
        <Panel id="market-pulse" title="Market mood" description={`Nifty 500 ${day === "Today" ? "today" : `on ${day}`}`}
            info="The gauge is the share of Nifty 500 stocks that rose. The bars are net buying (+) or selling (−) by foreign and domestic institutions in the cash market, from NSE." className="h-full">
            {isLoading ? <PanelSkeleton rows={4} /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load the market mood.</PanelMessage>
                : !b && flows.length === 0 ? <PanelMessage>NSE isn't answering right now.</PanelMessage> : (
                    <div className="space-y-5 p-4 pt-2">
                        {b && total > 0 && (
                            <figure className="flex flex-col items-center">
                                <Gauge up={up} />
                                <figcaption className="-mt-1 text-center">
                                    <span className="block font-display text-2xl font-semibold tabular-nums text-foreground">{Math.round(up * 100)}% up</span>
                                    <span className="block text-sm text-muted-foreground">{mood}</span>
                                    <span className="mt-1 flex justify-center gap-3 text-xs tabular-nums">
                                        <span className="text-q-risk-low">{b.advances} up</span>
                                        <span className="text-muted-foreground">{b.unchanged} flat</span>
                                        <span className="text-q-risk-high">{b.declines} down</span>
                                    </span>
                                </figcaption>
                            </figure>
                        )}
                        {flows.length > 0 && (
                            <div className="border-t border-border pt-4">
                                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Institutions, net{flows[0].date ? ` · ${flows[0].date}` : ""}</h3>
                                <ul className="space-y-2">
                                    {flows.map(f => (
                                        <li key={f.category} className="grid grid-cols-[4.5rem_1fr_5.5rem] items-center gap-2 text-sm">
                                            <span className="font-medium text-foreground">{f.category.replace("/FPI", "")}</span>
                                            {/* Bars grow from the middle: buying to the right, selling to the left */}
                                            <span className="relative h-4 rounded bg-muted/60" aria-hidden="true">
                                                <span className="absolute inset-y-0 left-1/2 w-px bg-border" />
                                                <span className={cn("absolute inset-y-0 rounded", f.net! >= 0 ? "left-1/2 bg-q-risk-low/70" : "right-1/2 bg-q-risk-high/70")}
                                                    style={{ width: `${Math.abs(f.net!) / maxFlow * 50}%` }} />
                                            </span>
                                            <span className={cn("text-right tabular-nums font-medium", f.net! >= 0 ? "text-q-risk-low" : "text-q-risk-high")}>{crore(f.net!)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                )}
        </Panel>
    )
}
