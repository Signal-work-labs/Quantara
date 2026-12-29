import { useState } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Download } from "lucide-react"
import apiClient from "@/lib/api"
import { exportToCsv } from "@/lib/export"
import { signalSummary } from "@/hooks/useSignals"
import { useWatchlist } from "@/hooks/useWatchlist"
import { usePortfolios } from "@/hooks/usePortfolios"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Chips } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import type { ApiSignal } from "@/types/api"
import { cleanTickerDisplay } from "@/lib/currency"

const KINDS: { type: string; label: string }[] = [
    { type: "large_deal", label: "Bulk & block deals" },
    { type: "promoter_pledge", label: "Promoter pledges" },
    { type: "promoter_holding_change", label: "Promoter stake changes" },
    { type: "institutional_buying", label: "US institutions buying" },
    { type: "insider_buying", label: "US insider buying" },
]

/** Bullish, bearish or neither, read the same way the scores read it. */
const direction = (s: ApiSignal): "Positive" | "Negative" | "Neutral" => {
    const d = s.metadata?.direction
    if (d === "bearish") return "Negative"
    if (d === "bullish" || s.signal_type.endsWith("_buying")) return "Positive"
    return "Neutral"
}
const TONE = { Positive: "positive", Negative: "negative", Neutral: "neutral" } as const
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })

/** Market events that often move a stock, newest first, filterable to what the user owns. */
export default function Signals() {
    const [kind, setKind] = useState<string | null>(null)
    const [mineOnly, setMineOnly] = useState(false)
    const { data: signals = [], isLoading, isError, refetch } = useQuery({
        queryKey: ["signals", "page"],
        queryFn: async () => (await apiClient.get<{ signals: ApiSignal[] }>("/signals", { params: { limit: 200 } })).data.signals ?? [],
        refetchInterval: 5 * 60_000, // the server collects signals hourly
    })
    const { data: watchlist = [] } = useWatchlist()
    const { data: portfolios = [] } = usePortfolios()
    const mine = new Set([...watchlist.map(w => w.ticker), ...portfolios.flatMap(p => p.positions.map(pos => pos.ticker))])

    const present = KINDS.filter(k => signals.some(s => s.signal_type === k.type)) // no chips for types with nothing to show
    const shown = signals.filter(s => (!kind || s.signal_type === kind) && (!mineOnly || mine.has(s.ticker)))

    const exportShown = () => exportToCsv("quantara_signals.csv", shown.map(s => ({
        date: day(s.timestamp), ticker: s.ticker, what_happened: signalSummary(s), direction: direction(s),
    })))

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="They include bulk and block deals, promoter pledges and promoter stake changes. Collected from NSE disclosures. Positive or negative is how such an event usually reads for a stock, not a prediction."
                title="Signals"
                description="Events that often move a stock, collected hourly from NSE."
                actions={<Button variant="outline" size="sm" onClick={exportShown} disabled={shown.length === 0} className="gap-1.5"><Download className="size-4" /> Export CSV</Button>}
            />

            <div className="flex flex-wrap items-center gap-3">
                <Chips label="Signal type" value={kind} onValueChange={setKind} items={present.map(k => ({ value: k.type, label: k.label }))} />
                <Checkbox className="ml-auto" checked={mineOnly} onCheckedChange={setMineOnly} label="Only stocks I hold or watch" />
            </div>

            <Panel id="signal-list" title={isLoading ? "Signals" : `${shown.length} signal${shown.length === 1 ? "" : "s"}`}
                description="Positive or negative is how the event usually reads for the stock, not a prediction">
                {isLoading ? <PanelSkeleton rows={6} /> : isError ? <div className="p-4"><Notice tone="error" onRetry={() => void refetch()}>Couldn't load signals.</Notice></div> : shown.length === 0 ? (
                    <EmptyState title={mineOnly ? "Nothing recent on your stocks" : "No signals yet"}>
                        {mineOnly ? "No deals, pledges or stake changes on the stocks you hold or watch lately." : "Signals are collected hourly from NSE."}
                    </EmptyState>
                ) : (
                    <Table>
                        <THead><tr><Th>Date</Th><Th sticky>Stock</Th><Th>What happened</Th><Th>Reads as</Th></tr></THead>
                        <TBody>
                            {shown.map(s => {
                                const dir = direction(s)
                                return (
                                    <Tr key={s.id}>
                                        <Td className="whitespace-nowrap text-muted-foreground">{day(s.timestamp)}</Td>
                                        <Td sticky rowHeader className="whitespace-nowrap font-medium">
                                            <Link to={`/research/${s.ticker}`} className="text-foreground hover:text-primary">{cleanTickerDisplay(s.ticker)}</Link>
                                            {mine.has(s.ticker) && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(yours)</span>}
                                        </Td>
                                        <Td className="min-w-56 text-foreground">{signalSummary(s)}</Td>
                                        <Td><Badge dot variant={TONE[dir]}>{dir}</Badge></Td>
                                    </Tr>
                                )
                            })}
                        </TBody>
                    </Table>
                )}
            </Panel>
        </div>
    )
}
