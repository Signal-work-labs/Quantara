import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
import { useWatchlist } from "@/hooks/useWatchlist"
import { cleanTickerDisplay } from "@/lib/currency"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { EmptyState } from "@/components/ui/feedback"
import { SearchInput } from "@/components/ui/field"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Chips, Segmented } from "@/components/ui/tabs"

interface Deal {
    ticker: string; company: string | null; deal_date: string; kind: "bulk" | "block"; client: string
    side: "BUY" | "SELL"; quantity: number; price: number; value: number
}

const RANGES = [[1, "Today"], [7, "7 days"], [30, "30 days"], [90, "90 days"]] as const
const crore = (v: number) => `₹${(v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 2 })} Cr`
const day = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })

/** NSE bulk and block deals: who bought or sold large stakes, kept day by day. */
export default function Deals() {
    const [days, setDays] = useState<number>(7)
    const [kind, setKind] = useState<"bulk" | "block" | null>(null)
    const [side, setSide] = useState<"BUY" | "SELL" | null>(null)
    const [query, setQuery] = useState("")
    const [mineOnly, setMineOnly] = useState(false)
    const { data: watchlist = [] } = useWatchlist()
    const { data, isLoading, isError } = useQuery({
        queryKey: ["deals", days],
        queryFn: async () => (await apiClient.get<Deal[]>("/market/deals", { params: { days } })).data,
        refetchInterval: 30 * 60_000,
    })
    const watched = useMemo(() => new Set(watchlist.map(w => w.ticker)), [watchlist])
    const q = query.trim().toLowerCase()
    const rows = (data ?? []).filter(d =>
        (!kind || d.kind === kind) && (!side || d.side === side)
        && (!mineOnly || watched.has(d.ticker))
        && (!q || d.ticker.toLowerCase().includes(q) || (d.company ?? "").toLowerCase().includes(q) || d.client.toLowerCase().includes(q)))
    const totals = rows.reduce((t, d) => ({ ...t, [d.side]: t[d.side] + d.value }), { BUY: 0, SELL: 0 })

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Bulk deals: one party trades at least 0.5% of a company's shares in a day. Block deals: a single trade of ₹10 Cr or more. Both are reported by NSE." title="Bulk & block deals"
                description="Large trades reported to NSE: bulk deals (at least 0.5% of a company) and block deals (₹10 Cr or more in one trade). Search by investor name to follow a fund. History starts 12 Nov 2026." />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <Segmented label="Period" value={String(days)} onValueChange={v => setDays(Number(v))} items={RANGES.map(([d, label]) => ({ value: String(d), label }))} />
                <Chips label="Deal type" value={kind} onValueChange={setKind} items={[{ value: "bulk", label: "Bulk" }, { value: "block", label: "Block" }]} />
                <Chips label="Side" value={side} onValueChange={setSide} allLabel="Buys & sells" items={[{ value: "BUY", label: "Buys" }, { value: "SELL", label: "Sells" }]} />
                <SearchInput aria-label="Search deals" value={query} onValueChange={setQuery} placeholder="Stock or investor…" className="w-full sm:w-60" />
                <Checkbox checked={mineOnly} onCheckedChange={setMineOnly} label="Watchlist only" />
            </div>
            <Panel id="deal-list" title={data ? `${rows.length} deal${rows.length === 1 ? "" : "s"}` : "Deals"}
                description={data ? <>Bought <span className="tabular-nums text-q-risk-low">{crore(totals.BUY)}</span>, sold <span className="tabular-nums text-q-risk-high">{crore(totals.SELL)}</span>{rows.length > 500 ? ". Showing the first 500; narrow by search or type." : ". Your watchlist stocks are highlighted."}</> : undefined}>
            {isLoading && <PanelSkeleton rows={6} />}
            {isError && <PanelMessage alert>Couldn't load deals.</PanelMessage>}
            {data && (
                <Table label="Deals">
                    <THead><tr>
                        <Th>Date</Th><Th>Stock</Th><Th>Investor</Th><Th>Side</Th><Th numeric>Quantity</Th><Th numeric>Price</Th><Th numeric>Value</Th>
                    </tr></THead>
                    <TBody>
                        {rows.length === 0 && <tr><td colSpan={7}><EmptyState title="No deals match">Try a longer period or clear the search.</EmptyState></td></tr>}
                        {rows.slice(0, 500).map((d, i) => (
                            <Tr key={`${d.deal_date}${d.ticker}${d.client}${d.side}${i}`} className={watched.has(d.ticker) ? "bg-primary/5" : undefined}>
                                <Td className="whitespace-nowrap text-muted-foreground">{day(d.deal_date)}</Td>
                                <Td>
                                    <Link to={`/research/${d.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(d.ticker)}</Link>
                                    <Badge className="ml-2">{d.kind === "bulk" ? "Bulk" : "Block"}</Badge>
                                    <div className="text-xs text-muted-foreground">{d.company}</div>
                                </Td>
                                <Td className="text-foreground">{d.client}</Td>
                                <Td><Badge variant={d.side === "BUY" ? "positive" : "negative"}>{d.side === "BUY" ? "Buy" : "Sell"}</Badge></Td>
                                <Td numeric>{d.quantity.toLocaleString("en-IN")}</Td>
                                <Td numeric>₹{d.price.toLocaleString("en-IN")}</Td>
                                <Td numeric className="text-foreground">{crore(d.value)}</Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            )}
            </Panel>
        </div>
    )
}
