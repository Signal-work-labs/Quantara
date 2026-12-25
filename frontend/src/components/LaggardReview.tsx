import { Link } from "react-router-dom"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useLaggards, type Laggard } from "@/hooks/usePortfolios"
import { fundName } from "@/lib/format"
import { money, pct, tone } from "@/lib/money"
import { cn } from "@/lib/utils"

const period = (g: Laggard) => g.years === 1 ? "1 year" : `${g.years} years`

/** On the Portfolios page: what you hold that trails its peers, furthest behind first, with the gain or loss a sale
 *  would book. */
export default function LaggardReview() {
    const { data, isLoading, isError } = useLaggards()
    const laggards = data?.laggards ?? [], unchecked = data?.unchecked ?? []
    return (
        <Panel id="laggards" info="Stocks are compared with their sector over the last year, funds with their category over 3 years (else 1). A holding lags when its yearly return is below the median of its peers: its sector for stocks, its category for funds." title="Lagging their peers"
            description="Holdings that trail their peers, furthest behind first.">
            {isLoading ? <PanelSkeleton rows={4} />
                : isError || !data ? <div className="p-4"><Notice tone="error">Couldn't check your holdings against their peers.</Notice></div>
                : (
                    <div className="p-4 space-y-4">
                        <p className="text-sm">
                            {laggards.length ? `${laggards.length} of ${laggards.length + data.keeping_up} holdings checked trail their peers.`
                                : data.keeping_up ? `All ${data.keeping_up} holdings checked keep up with their peers.` : "Nothing could be checked yet."}
                        </p>
                        {laggards.length > 0 && (
                            <Table className="-mx-4 w-[calc(100%+2rem)]">
                                <THead><tr><Th>Holding</Th><Th numeric>Behind</Th><Th numeric className="hidden sm:table-cell">Value</Th><Th numeric>Gain or loss</Th></tr></THead>
                                <TBody>
                                    {laggards.map(g => (
                                        <Tr key={g.code}>
                                            <Td rowHeader>
                                                {g.kind === "stock" ? <Link to={`/research/${g.code}`} className="text-foreground hover:text-primary">{g.name}</Link> : fundName(g.name)}
                                                <span className="block text-xs text-muted-foreground">
                                                    {period(g)}: {g.return_pct.toFixed(1)}% a year vs {g.peer_median.toFixed(1)}% for {g.peers}
                                                    {g.held_in.length > 0 && ` · in ${g.held_in.join(", ")}`}
                                                </span>
                                            </Td>
                                            <Td numeric className={cn(g.behind >= 10 && "text-q-risk-high")}>{g.behind.toFixed(1)} pts</Td>
                                            <Td numeric className="hidden sm:table-cell">{money(g.value, "INR")}</Td>
                                            <Td numeric className={tone(g.gain)}>
                                                {money(g.gain, "INR", true)} <span className="block text-xs sm:inline">{pct(g.gain_pct)}</span>
                                            </Td>
                                        </Tr>
                                    ))}
                                </TBody>
                            </Table>
                        )}
                        <div className="text-xs text-muted-foreground space-y-1">
                            {laggards.length > 0 && <p>Trailing for a while isn't a reason to sell on its own: open the stock and check its results and news first. Selling one at a loss can offset gains elsewhere, see <Link to="/tax" className="underline">Tax harvesting</Link>.</p>}
                            {unchecked.length > 0 && <p>Not judged (too few peers or too short a history): {unchecked.map(n => fundName(n)).join(", ")}.</p>}
                        </div>
                    </div>
                )}
        </Panel>
    )
}
