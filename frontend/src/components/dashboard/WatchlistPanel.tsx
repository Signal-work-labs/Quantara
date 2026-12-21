import { Link } from "react-router-dom"
import { Star } from "lucide-react"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Change } from "@/components/ui/data"
import { EmptyState } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useWatchlist } from "@/hooks/useWatchlist"
import { riskWord } from "@/components/dashboard/riskWord"

/** Stocks the user starred: today's move and how risky each is. */
export default function WatchlistPanel() {
    const { data: items = [], isLoading, isError } = useWatchlist()
    return (
        <Panel id="watchlist" title="Watchlist" description="Stocks you've starred"
            action={<Button asChild variant="link" size="xs"><Link to="/explorer">Find stocks</Link></Button>}>
            {isLoading ? <PanelSkeleton /> : isError ? <PanelMessage alert>Couldn't load your watchlist.</PanelMessage> : items.length === 0 ? (
                <EmptyState icon={Star} title="Nothing starred yet">Star a stock on its page or in Find stocks to follow it here.</EmptyState>
            ) : (
                <Table>
                    <THead><tr><Th>Stock</Th><Th numeric>Price</Th><Th numeric>Today</Th><Th numeric>Risk</Th></tr></THead>
                    <TBody>
                        {items.map(w => (
                            <Tr key={w.ticker}>
                                <Td>
                                    <Link to={`/research/${w.ticker}`} className="font-medium text-foreground hover:text-primary">{w.ticker}</Link>
                                    <span className="block max-w-[16rem] truncate text-xs text-muted-foreground">{w.name}</span>
                                </Td>
                                <Td numeric>{w.price}{w.price_stale && <span className="block text-xs text-muted-foreground">Last verified</span>}</Td>
                                <Td numeric className="text-xs">{w.change_pct != null && <Change value={w.change_pct} />}</Td>
                                <Td numeric className="text-xs">{riskWord(w.risk)}{w.risk !== null && <span className="text-muted-foreground"> · {Math.round(w.risk)}</span>}</Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            )}
        </Panel>
    )
}
