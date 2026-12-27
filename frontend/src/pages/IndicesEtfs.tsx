import { Fragment, useMemo, useState } from "react"
import { useMarketRefetch } from "@/hooks/useMarketStatus"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
import { ChevronRight } from "lucide-react"
import { cleanTickerDisplay } from "@/lib/currency"
import { cn } from "@/lib/utils"
import { indexLevel } from "@/lib/format"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Change } from "@/components/ui/data"
import { EmptyState, Notice, SkeletonRows } from "@/components/ui/feedback"
import { SearchInput } from "@/components/ui/field"
import { Select } from "@/components/ui/select"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import { Chips, TabPanel, Tabs } from "@/components/ui/tabs"
import { Tip } from "@/components/ui/tooltip"

interface IndexSummary {
    name: string; category: string; last: number | null; change_pct: number | null; pe: number | null; pb: number | null
    dividend_yield: number | null; year_high: number | null; year_low: number | null; return_30d: number | null
    return_1y: number | null; advances: number | null; declines: number | null
}
interface IndexMember {
    ticker: string; name: string | null; sector: string | null; price: number | null; change_pct: number | null
    pe: number | null; market_cap: number | null; return_1y_pct: number | null
}
interface Etf {
    symbol: string; underlying: string | null; category: string; price: number | null; change_pct: number | null
    nav: number | null; premium_pct: number | null; traded_value: number | null; year_high: number | null
    year_low: number | null; return_30d: number | null; return_1y: number | null
}

const num = (n: number | null, digits = 2) => (n === null ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: digits }))
const pct = (n: number | null) => (n === null ? "—" : <Change value={n} />)
const crore = (n: number | null) => (n === null ? "—" : `₹${(n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`)
const Unavailable = ({ what }: { what: string }) => <div className="p-4"><Notice tone="warning">{what} unavailable from NSE right now.</Notice></div>

function Constituents({ name }: { name: string }) {
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["index", name],
        queryFn: async () => (await apiClient.get<{ members: IndexMember[] | null }>(`/market/indices/${encodeURIComponent(name)}`)).data,
        staleTime: 5 * 60 * 1000,
    })
    if (isLoading) return <SkeletonRows rows={3} className="p-0" />
    if (isError) return <Notice tone="error" onRetry={() => void refetch()}>Couldn't load constituents.</Notice>
    if (!data?.members) return <p className="text-sm text-muted-foreground">The list of stocks in this index isn't available right now.</p>
    const moves = data.members.map(m => m.change_pct).filter((c): c is number => c !== null)
    const up = moves.filter(c => c > 0).length
    return (
        <div className="space-y-2">
            <p className="text-xs text-muted-foreground">{data.members.length} stock{data.members.length === 1 ? "" : "s"}, largest first. {up} up and {moves.length - up} down today, among those with prices.</p>
            <Table>
                <THead><tr><Th>Stock</Th><Th>Sector</Th><Th numeric>Price</Th><Th numeric>Today</Th><Th numeric><Term name="pe" /></Th><Th numeric>1Y</Th></tr></THead>
                <TBody>
                    {data.members.map(m => (
                        <Tr key={m.ticker}>
                            <Td><Link to={`/research/${m.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(m.ticker)}</Link> <span className="text-xs text-muted-foreground">{m.name}</span></Td>
                            <Td className="text-xs text-muted-foreground">{m.sector ?? "—"}</Td>
                            <Td numeric>{m.price === null ? "—" : `₹${num(m.price)}`}</Td>
                            <Td numeric>{pct(m.change_pct)}</Td>
                            <Td numeric className="text-muted-foreground">{num(m.pe, 1)}</Td>
                            <Td numeric>{pct(m.return_1y_pct)}</Td>
                        </Tr>
                    ))}
                </TBody>
            </Table>
        </div>
    )
}

function Indices() {
    const [category, setCategory] = useState<string | null>(null)
    const [open, setOpen] = useState<string | null>(null)
    const { data, isLoading, isError } = useQuery({
        queryKey: ["indices"],
        queryFn: async () => (await apiClient.get<IndexSummary[] | null>("/market/indices")).data,
        refetchInterval: useMarketRefetch(),
    })
    const categories = useMemo(() => [...new Set((data ?? []).map(i => i.category))], [data])
    if (isLoading) return <Panel id="index-list" info="Price returns: dividends are not included." title="Indices"><PanelSkeleton rows={6} /></Panel>
    if (isError || !data) return <Panel id="index-list" info="Price returns: dividends are not included." title="Indices"><Unavailable what="Indices" /></Panel>
    const rows = data.filter(i => !category || i.category === category)
    // Valuation and breadth come only from NSE; when the levels come from elsewhere they're all empty, so hide them
    const valued = data.some(i => i.pe !== null || i.advances !== null)
    return (
        <div className="space-y-3">
            <Chips label="Index category" value={category} onValueChange={setCategory} items={categories.map(c => ({ value: c, label: c }))} />
            <Panel id="index-list" info="Price returns: dividends are not included." title={`${rows.length} ind${rows.length === 1 ? "ex" : "ices"}`} description={valued ? "Open an index to see its stocks. 1M and 1Y are price returns." : "1M and 1Y are price returns. Valuation and breadth aren't available right now."}>
                <Table label="Indices">
                    <THead><tr>
                        <Th sticky><Term name="index" /></Th><Th numeric>Level</Th><Th numeric>Today</Th><Th numeric>1M</Th><Th numeric>1Y</Th>
                        {valued && <><Th numeric><Term name="pe" /></Th><Th numeric><Term name="pb" /></Th><Th numeric><Term name="dividendYield">Div. yield</Term></Th><Th numeric>Adv / Dec</Th></>}
                    </tr></THead>
                    <TBody>
                        {rows.map(i => (
                            <Fragment key={i.name}>
                                <Tr>
                                    <Td sticky>
                                        <button type="button" aria-expanded={open === i.name} onClick={() => setOpen(open === i.name ? null : i.name)}
                                            className="inline-flex items-center gap-1.5 text-left font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">
                                            <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open === i.name && "rotate-90")} aria-hidden="true" />{i.name}
                                        </button>
                                    </Td>
                                    <Td numeric>{indexLevel(i.last)}</Td>
                                    <Td numeric>{pct(i.change_pct)}</Td>
                                    <Td numeric>{pct(i.return_30d)}</Td>
                                    <Td numeric>{pct(i.return_1y)}</Td>
                                    {valued && <>
                                        <Td numeric className="text-muted-foreground">{num(i.pe, 1)}</Td>
                                        <Td numeric className="text-muted-foreground">{num(i.pb, 1)}</Td>
                                        <Td numeric className="text-muted-foreground">{i.dividend_yield === null ? "—" : `${i.dividend_yield}%`}</Td>
                                        <Td numeric className="text-muted-foreground">{i.advances === null ? "—" : `${i.advances} / ${i.declines}`}</Td>
                                    </>}
                                </Tr>
                                {open === i.name && (
                                    <tr><td colSpan={valued ? 9 : 5} className="bg-muted/20 px-4 py-3"><Constituents name={i.name} /></td></tr>
                                )}
                            </Fragment>
                        ))}
                    </TBody>
                </Table>
            </Panel>
        </div>
    )
}

type EtfSort = "traded_value" | "return_1y" | "change_pct"

function Etfs() {
    const [category, setCategory] = useState<string | null>(null)
    const [query, setQuery] = useState("")
    const [sortPick, setSort] = useState<EtfSort | null>(null)
    const { data, isLoading, isError } = useQuery({
        queryKey: ["etfs"],
        queryFn: async () => (await apiClient.get<Etf[] | null>("/market/etfs")).data,
        refetchInterval: useMarketRefetch(),
    })
    const categories = useMemo(() => {
        const counts = new Map<string, number>()
        for (const e of data ?? []) counts.set(e.category, (counts.get(e.category) ?? 0) + 1)
        return [...counts.entries()].sort((a, b) => b[1] - a[1])
    }, [data])
    if (isLoading) return <Panel id="etf-list" info="NAV is the value of the ETF's holdings per unit. Premium or discount is the market price against it." title="ETFs"><PanelSkeleton rows={6} /></Panel>
    if (isError || !data) return <Panel id="etf-list" info="NAV is the value of the ETF's holdings per unit. Premium or discount is the market price against it." title="ETFs"><Unavailable what="ETFs" /></Panel>
    // Traded value comes only from NSE; without it, sort by the 1-year return instead of an empty column
    const traded = data.some(e => e.traded_value !== null)
    const sort: EtfSort = sortPick ?? (traded ? "traded_value" : "return_1y")
    const q = query.trim().toLowerCase()
    const rows = data
        .filter(e => (!category || e.category === category) && (!q || e.symbol.toLowerCase().includes(q) || (e.underlying ?? "").toLowerCase().includes(q)))
        .sort((a, b) => (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity))
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <SearchInput aria-label="Search ETFs" value={query} onValueChange={setQuery} placeholder="Symbol or underlying…" className="w-full sm:w-60" />
                <Select aria-label="Sort ETFs" value={sort} onValueChange={setSort} className="w-44"
                    options={[...(traded ? [{ value: "traded_value" as const, label: "Most traded" }] : []), { value: "return_1y", label: "1-year return" }, { value: "change_pct", label: "Today" }]} />
            </div>
            <Chips label="ETF category" value={category} onValueChange={setCategory} allLabel={<>All <span className="tabular-nums opacity-70">{data.length}</span></>}
                items={categories.map(([c, n]) => ({ value: c, label: c, count: n }))} />
            <Panel id="etf-list" info="NAV is the value of the ETF's holdings per unit. Premium or discount is the market price against it." title={`${rows.length} ETF${rows.length === 1 ? "" : "s"}`}
                description={<>"vs NAV" is the price against the fund's last published net asset value; a gap of 1% or more is highlighted, since buying at a premium costs you that gap.{rows.length > 300 ? " Showing the first 300." : ""}</>}>
                <Table label="ETFs">
                    <THead><tr>
                        <Th sticky><Term name="etf" /></Th><Th numeric>Price</Th><Th numeric>Today</Th>
                        <Th numeric><Tip label="Price vs the fund's net asset value; negative is a discount"><span className="underline decoration-dotted underline-offset-4">vs NAV</span></Tip></Th>
                        {traded && <Th numeric>Traded</Th>}<Th numeric>1M</Th><Th numeric>1Y</Th>
                    </tr></THead>
                    <TBody>
                        {rows.length === 0 && <tr><td colSpan={traded ? 7 : 6}><EmptyState title="No ETFs match">Try another category or clear the search.</EmptyState></td></tr>}
                        {rows.slice(0, 300).map(e => (
                            <Tr key={e.symbol}>
                                <Td sticky>
                                    <span className="font-medium text-foreground">{e.symbol}</span>
                                    <Badge className="ml-2">{e.category}</Badge>
                                    <div className="max-w-[360px] truncate text-xs text-muted-foreground">{e.underlying}</div>
                                </Td>
                                <Td numeric>{e.price === null ? "—" : `₹${num(e.price)}`}</Td>
                                <Td numeric>{pct(e.change_pct)}</Td>
                                <Td numeric className={e.premium_pct !== null && Math.abs(e.premium_pct) >= 1 ? "font-medium text-q-warning" : "text-muted-foreground"}>
                                    {e.premium_pct === null ? "—" : `${e.premium_pct > 0 ? "+" : ""}${e.premium_pct.toFixed(2)}%`}
                                </Td>
                                {traded && <Td numeric className="text-muted-foreground">{crore(e.traded_value)}</Td>}
                                <Td numeric>{pct(e.return_30d)}</Td>
                                <Td numeric>{pct(e.return_1y)}</Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            </Panel>
        </div>
    )
}

/** NSE indices (valuation, returns, constituents) and every NSE ETF. */
export default function IndicesEtfs() {
    const [tab, setTab] = useState<"indices" | "etfs">("indices")
    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Updates every minute while the market is open. An ETF trading above its NAV is at a premium, below at a discount. A large gap means you pay more or get less than the holdings are worth." title="Indices & ETFs" description="NSE indices, and every NSE-listed ETF against its NAV." />
            <Tabs label="Indices and ETFs" value={tab} onValueChange={setTab} items={[{ value: "indices", label: "Indices" }, { value: "etfs", label: "ETFs" }]}>
                <TabPanel value="indices"><Indices /></TabPanel>
                <TabPanel value="etfs"><Etfs /></TabPanel>
            </Tabs>
        </div>
    )
}
