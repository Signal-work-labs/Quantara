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
                    <THead><tr><Th>Instrument</Th><Th className="hidden sm:table-cell">Source & freshness</Th><Th numeric>Price</Th><Th numeric>{day === "Today" ? "1D change" : `Change, ${day}`}</Th><Th numeric className="hidden md:table-cell">Risk</Th></tr></THead>
                    <TBody>
                        {items.map(w => (
                            <Tr key={w.ticker}>
                                <Td>
                                    <Link to={`/research/${w.ticker}`} className="font-display font-semibold text-foreground hover:text-primary">{w.name || cleanTickerDisplay(w.ticker)}</Link>
                                    <span className="block tabular-nums text-xs text-muted-foreground">{exchange(w.ticker)} · {cleanTickerDisplay(w.ticker)}</span>
                                </Td>
                                <Td className="hidden whitespace-nowrap tabular-nums text-xs text-muted-foreground sm:table-cell">
                                    {exchange(w.ticker)} · {w.price_stale ? <span className="text-q-warning">Last verified</span> : open ? "Latest price" : "Last close"}
                                </Td>
                                <Td numeric>{w.price}</Td>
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
