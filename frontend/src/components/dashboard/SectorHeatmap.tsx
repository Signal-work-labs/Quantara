import { Link } from "react-router-dom"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { useMarketOverview } from "@/hooks/useMarketOverview"
import { useSessionLabel } from "@/hooks/useDataHealth"
import { pct } from "@/lib/money"
import { cn } from "@/lib/utils"

// A 3% day fills a tile completely; smaller moves are paler
const FULL_AT = 3
const shortName = (name: string) => name.replace(/^NIFTY\s+/i, "").replace(/\bFINANCIAL SERVICES\b/i, "FIN SERVICES")

/** Today's sector moves as coloured tiles, greener for bigger gains and redder for bigger falls. */
export default function SectorHeatmap({ showLink = true }: { showLink?: boolean }) {
    const { data, isLoading, isError, refetch } = useMarketOverview()
    const day = useSessionLabel()
    // NSE's sector indices when NSE answers; otherwise the average move of the tracked stocks in each sector
    const tiles = data?.sector_indices?.length
        ? data.sector_indices.filter(x => x.change_pct != null).map(x => ({ name: shortName(x.name), change: x.change_pct as number }))
        : (data?.sectors ?? []).map(x => ({ name: x.sector, change: x.avg_change_pct }))
    return (
        <Panel id="sector-heatmap" title="Sector heatmap" description={`${day === "Today" ? "Today's" : `${day}'s`} move in each sector, ${data?.sector_indices?.length ? "NSE sector indices" : "tracked stocks"}`}
            info="Each tile is a sector. Green rose, red fell; the stronger the colour, the bigger the move (a 3% move or more is full colour)."
            action={showLink ? <Button asChild variant="link" size="xs"><Link to="/markets">Markets</Link></Button> : undefined} className="flex h-full flex-col">
            {isLoading ? <PanelSkeleton rows={3} /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load sector moves.</PanelMessage>
                : tiles.length === 0 ? <PanelMessage>No sector moves yet.</PanelMessage> : (
                    <ul className="grid flex-1 auto-rows-fr grid-cols-2 gap-1.5 p-4 pt-2 sm:grid-cols-3 md:grid-cols-4">
                        {[...tiles].sort((a, b) => b.change - a.change).map(t => {
                            const strength = Math.min(Math.abs(t.change) / FULL_AT, 1)
                            const colour = t.change >= 0 ? "145 60% 45%" : "0 78% 60%"  // light enough that dark text passes 4.5:1 at full colour; on the dark theme pale tiles keep light text
                            return (
                                <li key={t.name} className={cn("flex min-h-16 flex-col justify-between rounded-md p-2.5", strength > 0.85 ? "text-[hsl(220_5%_11%)]"
                                    : strength > 0.5 ? "text-[hsl(220_5%_11%)] dark:text-foreground" : "text-foreground")}
                                    style={{ backgroundColor: `hsl(${colour} / ${0.12 + strength * 0.88})` }}>
                                    <span className="line-clamp-2 text-[11px] font-semibold uppercase leading-tight">{t.name}</span>
                                    <span className="font-display text-base font-semibold tabular-nums">{pct(t.change)}</span>
                                </li>
                            )
                        })}
                    </ul>
                )}
        </Panel>
    )
}
