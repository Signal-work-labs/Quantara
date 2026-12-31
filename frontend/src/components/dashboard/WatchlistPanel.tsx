import { Link } from "react-router-dom"
import { Star } from "lucide-react"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Change } from "@/components/ui/data"
import { EmptyState } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useWatchlist } from "@/hooks/useWatchlist"
import { useDataHealth, useSessionLabel } from "@/hooks/useDataHealth"
import { riskWord } from "@/components/dashboard/riskWord"
import { cleanTickerDisplay } from "@/lib/currency"
import { tone } from "@/lib/money"
import { cn } from "@/lib/utils"
import StockBadge from "@/components/ui/StockBadge"
import Sparkline from "@/components/ui/Sparkline"

const exchange = (ticker: string) => (ticker.endsWith(".NS") ? "NSE" : ticker.endsWith(".BO") ? "BSE" : "US")

/** Stocks the user starred: where each price comes from and whether it's current, today's move and how risky each is. */
export default function WatchlistPanel() {
    const { data: items = [], isLoading, isError, refetch } = useWatchlist()
    const day = useSessionLabel()
    const open = useDataHealth().data?.market_state === "open"
    return (
        <Panel id="watchlist" info="Star a stock on its page to add it here. Last verified means a fresh price wasn't available, so the last confirmed one is shown." title="Watchlist" description="Stocks you've starred"
            action={<Button asChild variant="link" size="xs"><Link to="/explorer">Find stocks</Link></Button>}>
            {isLoading ? <PanelSkeleton /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load your watchlist.</PanelMessage> : items.length === 0 ? (
                <EmptyState icon={Star} title="Nothing starred yet">Star a stock on its page or in Find stocks to follow it here.</EmptyState>
            ) : (
                <Table className="mt-2">
                    <THead><tr><Th>Instrument</Th><Th className="hidden sm:table-cell">Source & freshness</Th><Th numeric>Price</Th><Th className="hidden w-24 lg:table-cell"><abbr title="Last month" className="no-underline">1M</abbr></Th><Th numeric>{day === "Today" ? "1D change" : `Change, ${day}`}</Th><Th numeric className="hidden md:table-cell">Risk</Th></tr></THead>
                    <TBody>
                        {items.map(w => (
                            <Tr key={w.ticker}>
                                <Td>
                                    <span className="flex items-center gap-3">
                                        <StockBadge ticker={w.ticker} name={w.name} />
                                        <span className="min-w-0">
                                            <Link to={`/research/${w.ticker}`} className="font-display font-semibold text-foreground hover:text-primary">{w.name || cleanTickerDisplay(w.ticker)}</Link>
                                            <span className="block tabular-nums text-xs text-muted-foreground">{exchange(w.ticker)} · {cleanTickerDisplay(w.ticker)}</span>
                                        </span>
                                    </span>
                                </Td>
                                <Td className="hidden whitespace-nowrap tabular-nums text-xs text-muted-foreground sm:table-cell">
                                    {exchange(w.ticker)} · {w.price_stale ? <span className="text-q-warning">Last verified</span> : open ? "Latest price" : "Last close"}
                                </Td>
                                <Td numeric className={cn("font-medium", tone(w.change_pct))}>{w.price}</Td>
                                <Td className="hidden lg:table-cell"><Sparkline ticker={w.ticker} /></Td>
                                <Td numeric>{w.change_pct != null && <Change value={w.change_pct} />}</Td>
                                <Td numeric className="hidden text-xs md:table-cell">{riskWord(w.risk)}{w.risk !== null && <span className="text-muted-foreground"> · {Math.round(w.risk)}</span>}</Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            )}
        </Panel>
    )
}
