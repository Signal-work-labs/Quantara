import { useQuery } from "@tanstack/react-query"
import { useMarketRefetch } from "@/hooks/useMarketStatus"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
import { ChevronRight } from "lucide-react"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Change } from "@/components/ui/data"
import { Notice } from "@/components/ui/feedback"
import { StackedBar } from "@/components/ui/meter"
import { cn } from "@/lib/utils"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import { cleanTickerDisplay } from "@/lib/currency"
import { indexLevel } from "@/lib/format"
import { useSessionLabel } from "@/hooks/useDataHealth"
import { tone } from "@/lib/money"
import StockBadge from "@/components/ui/StockBadge"
import Sparkline from "@/components/ui/Sparkline"

// Yahoo symbols for the index cards that get a month's trend line; the others show the level alone
const INDEX_TICKERS: Record<string, string> = { "NIFTY 50": "^NSEI", SENSEX: "^BSESN", "NIFTY BANK": "^NSEBANK" }

interface IndexQuote { name: string; last: number | null; change: number | null; change_pct: number | null }
interface Flow { category: string; date: string | null; buy: number | null; sell: number | null; net: number | null }
interface Mover { ticker: string; name: string | null; price: number; change_pct: number; turnover?: number | null }
interface Sector { sector: string; stocks: number; avg_change_pct: number; avg_pe: number | null }
interface Overview {
    indices: IndexQuote[] | null
    sector_indices: IndexQuote[] | null
    breadth: { advances: number; declines: number; unchanged: number } | null
    flows: Flow[] | null
    gainers: Mover[]
    losers: Mover[]
    sectors: Sector[]
    most_traded?: Mover[]
}
interface ThemeMember { ticker: string; name: string | null; change_pct: number | null; return_1y_pct: number | null }
interface Theme { name: string; members: ThemeMember[]; avg_change_pct: number | null }

const number = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: 2 }))
const StockLink = ({ ticker }: { ticker: string }) => (
    <Link to={`/research/${ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(ticker)}</Link>
)

/** Gainers or losers as a row of cards: easier to scan than a table, like a market app's movers strip. */
function MoverCards({ title, rows }: { title: string; rows: Mover[] }) {
    const day = useSessionLabel()
    return (
        <Panel id={`movers-${slug(title)}`} info="Only stocks with at least ₹1 Cr traded in the session, so thinly traded stocks don't crowd the list." title={title}
            description={`${day}, among tracked NSE stocks with at least ₹1 Cr traded`}>
            {rows.length === 0 ? <PanelMessage>No recent prices.</PanelMessage> : (
                <ul className="grid grid-cols-2 gap-3 p-4 pt-2 sm:grid-cols-3 lg:grid-cols-5">
                    {rows.map(m => (
                        <li key={m.ticker}>
                            <Link to={`/research/${m.ticker}`} className="flex h-full flex-col gap-2 rounded-lg border border-border p-3 transition-colors hover:border-primary/40 hover:bg-muted/40">
                                <StockBadge ticker={m.ticker} name={m.name} />
                                <span className="min-w-0">
                                    <span className="block truncate text-sm font-medium text-foreground">{m.name || cleanTickerDisplay(m.ticker)}</span>
                                    <span className="block text-xs text-muted-foreground">{cleanTickerDisplay(m.ticker)}</span>
                                </span>
                                <span className="mt-auto">
                                    <span className="block text-sm tabular-nums text-foreground">₹{number(m.price)}</span>
                                    <Change value={m.change_pct} arrow className="text-sm font-medium" />
                                </span>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </Panel>
    )
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-")

function Movers({ title, rows, note = "Among tracked NSE stocks with at least ₹1 Cr traded" }: { title: string; rows: Mover[]; note?: string }) {
    const traded = rows.some(m => m.turnover != null)
    const day = useSessionLabel()
    return (
        <Panel id={`movers-${slug(title)}`} info="Only stocks with at least ₹1 Cr traded in the session, so thinly traded stocks don't crowd the list." title={title} description={note}>
            {rows.length === 0 ? <PanelMessage>No recent prices.</PanelMessage> : (
                <Table>
                    <THead><tr><Th>Stock</Th>{traded && <Th numeric>Traded</Th>}<Th numeric>Price</Th><Th numeric>{day}</Th></tr></THead>
                    <TBody>
                        {rows.map(m => (
                            <Tr key={m.ticker}>
                                <Td className="max-w-0 w-full"><span className="flex items-center gap-2"><StockBadge ticker={m.ticker} name={m.name} size="sm" /><span className="block min-w-0 truncate"><StockLink ticker={m.ticker} /> <span className="text-xs text-muted-foreground">{m.name}</span></span></span></Td>
                                {traded && <Td numeric className="text-xs">{m.turnover != null && `₹${(m.turnover / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`}</Td>}
                                <Td numeric className="text-xs text-muted-foreground">₹{number(m.price)}</Td>
                                <Td numeric className="text-xs"><Change value={m.change_pct} /></Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            )}
        </Panel>
    )
}

interface Filing { id?: number | null; ticker: string; company: string | null; category: string | null; filed_at: string | null; headline?: string | null }
const filedAt = (s: string) => new Date(s.replace(" ", "T")).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })

/** The newest few exchange filings; the full list is on Filings. Shares the Filings page's query, so no second fetch there. */
function LatestFilings() {
    const { data } = useQuery({
        queryKey: ["filings", 1],
        queryFn: async () => (await apiClient.get<Filing[] | null>("/market/filings", { params: { days: 1 } })).data,
        refetchInterval: 120_000,
    })
    if (!data?.length) return null
    return (
        <Panel id="latest-filings" title="Latest filings" action={<Button asChild variant="link" size="xs"><Link to="/filings">All filings</Link></Button>}>
            <ul className="divide-y divide-border px-4 pb-2">
                {data.slice(0, 4).map(f => (
                    <li key={f.id ?? `${f.ticker}${f.filed_at}`} className="py-2.5">
                        <Link to={`/research/${f.ticker}`} className="block truncate font-display text-sm font-semibold text-foreground hover:text-primary">
                            {f.company ?? cleanTickerDisplay(f.ticker)}{(f.headline || f.category) && <span className="font-sans font-normal text-muted-foreground"> · {f.headline || f.category}</span>}
                        </Link>
                        <span className="tabular-nums text-xs text-muted-foreground">NSE{f.filed_at && ` · ${filedAt(f.filed_at)} IST`}</span>
                    </li>
                ))}
            </ul>
        </Panel>
    )
}

const chipTone = (v: number | null) => (!v ? "bg-muted" : v > 0 ? "bg-q-risk-low/10" : "bg-q-risk-high/10")

export default function Markets() {
    const refetchInterval = useMarketRefetch()
    const day = useSessionLabel()
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["market", "overview"],
        queryFn: async () => (await apiClient.get<Overview>("/market/overview")).data,
        refetchInterval,
    })
    const { data: themes, isError: themesError, refetch: refetchThemes } = useQuery({
        queryKey: ["market", "themes"],
        queryFn: async () => (await apiClient.get<Theme[]>("/market/themes")).data,
        staleTime: 10 * 60 * 1000,
    })
    const breadth = data?.breadth
    const breadthTotal = breadth ? breadth.advances + breadth.declines + breadth.unchanged : 0
    const flowDate = data?.flows?.[0]?.date
    const orderedThemes = [...(themes ?? [])].sort((a, b) => (b.avg_change_pct ?? -Infinity) - (a.avg_change_pct ?? -Infinity))

    // Sections that come from NSE's own feeds; when NSE doesn't answer they're named once at the top, not shown empty
    const missing = data ? [
        !data.indices && "index levels", !breadth && "breadth", !data.flows && "institutional flows", !data.sector_indices && "sector indices",
    ].filter(Boolean) as string[] : []

    return (
        <div className="mx-auto max-w-[1400px] space-y-6 p-4 md:p-6">
            <PageHeader info="Index levels, breadth, flows and sector indices come from NSE. Movers, sectors and themes come from the prices Quantara tracks." title="Markets overview" description="The Indian market today."
                actions={<nav aria-label="More on markets" className="flex gap-4 text-sm font-bold">
                    <Link to="/events" className="text-primary hover:underline">Events</Link>
                    <Link to="/ipos" className="text-primary hover:underline">IPOs</Link>
                    <Link to="/filings" className="text-primary hover:underline">Filings</Link>
                    <Link to="/deals" className="text-primary hover:underline">Bulk & block deals</Link>
                </nav>} />
            {isLoading && <Panel id="markets-loading" title="Indices"><PanelSkeleton rows={4} /></Panel>}
            {isError && !data && (
                <Notice tone="error" title="Couldn't load market data" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>}>
                    Check your connection; prices refresh every two minutes.
                </Notice>
            )}
            {data && (
                <>
                    {missing.length > 0 && (
                        <Notice tone="warning" title="Some NSE data is unavailable right now">
                            {missing.join(", ").replace(/^./, c => c.toUpperCase())} will be back when NSE answers again. Movers, sectors and themes come from tracked stock prices.
                        </Notice>
                    )}
                    {data.indices && (
                        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                            {data.indices.map(i => (
                                <li key={i.name} className="rounded-xl border border-border bg-card p-4">
                                    <div className="flex items-start justify-between gap-2">
                                        <span className="min-w-0 font-display text-sm font-semibold uppercase leading-tight text-foreground">{i.name}</span>
                                        {i.change_pct != null && <Change value={i.change_pct} className={cn("shrink-0 rounded px-1.5 py-0.5 tabular-nums text-xs", chipTone(i.change_pct))} />}
                                    </div>
                                    <p className={cn("mt-2 font-display text-2xl font-semibold tabular-nums", i.name.includes("VIX") ? "text-foreground" : tone(i.change_pct))}>{indexLevel(i.last)}</p>
                                    {i.change != null && <p className="tabular-nums text-xs text-muted-foreground">{i.change > 0 ? "+" : ""}{number(i.change)} · NSE</p>}
                                    {INDEX_TICKERS[i.name] && <Sparkline ticker={INDEX_TICKERS[i.name]} className="mt-2" />}
                                </li>
                            ))}
                        </ul>
                    )}

                    <MoverCards title="Top gainers" rows={data.gainers} />
                    <MoverCards title="Top losers" rows={data.losers} />
                    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
                        <div className="space-y-6 lg:col-span-2">
                            {data.sector_indices && (
                                <Panel id="sector-indices" title="Sector indices" description="NSE sector indices, best first" info="Today's change in NSE's official sector indices, such as Nifty Bank and Nifty IT.">
                                    <Table className="mt-2">
                                        <THead><tr><Th>Sector index</Th><Th numeric>Close</Th><Th numeric>1D</Th></tr></THead>
                                        <TBody>
                                            {data.sector_indices.map(x => (
                                                <Tr key={x.name}>
                                                    <Td className="font-display font-semibold text-foreground">{x.name}</Td>
                                                    <Td numeric>{indexLevel(x.last)}</Td>
                                                    <Td numeric><Change value={x.change_pct} /></Td>
                                                </Tr>
                                            ))}
                                        </TBody>
                                    </Table>
                                </Panel>
                            )}
                        </div>
                        <div className="space-y-6">
                            {breadth && (
                                <Panel id="breadth" title="Market breadth" description={`Nifty 500 stocks up and down ${day === "Today" ? "today" : `on ${day}`}`} info="How many stocks rose versus fell. More rising than falling means the move is broad, not carried by a few large stocks.">
                                    <div className="p-4">
                                        <StackedBar label="Market breadth" segments={[
                                            { label: "Up", pct: breadth.advances / breadthTotal * 100, className: "bg-q-risk-low" },
                                            { label: "Flat", pct: breadth.unchanged / breadthTotal * 100, className: "bg-muted-foreground/40" },
                                            { label: "Down", pct: breadth.declines / breadthTotal * 100, className: "bg-q-risk-high" },
                                        ]} />
                                        <p className="mt-3 flex justify-between text-xs tabular-nums">
                                            <span className="text-q-risk-low">{breadth.advances} up</span>
                                            <span className="text-muted-foreground">{breadth.unchanged} flat</span>
                                            <span className="text-q-risk-high">{breadth.declines} down</span>
                                        </p>
                                    </div>
                                </Panel>
                            )}
                            {data.flows && (
                                <Panel id="flows" title="Institutional flows" info="Net buying by foreign (FII/FPI) and domestic (DII) institutions in the cash market, as reported by NSE. Positive means they bought more than they sold." description={`Cash market, ₹ crore${flowDate ? `, ${flowDate}` : ""}. Net above zero means they bought more than they sold.`}>
                                    <dl className="grid grid-cols-1 gap-3 p-4 pt-3 sm:grid-cols-2">
                                        {data.flows.map(f => (
                                            <div key={f.category} className="rounded-lg bg-muted/60 p-3">
                                                <dt className="text-sm font-bold text-foreground">{f.category} net</dt>
                                                <dd className={cn("font-display text-lg font-semibold tabular-nums", (f.net ?? 0) >= 0 ? "text-q-risk-low" : "text-q-risk-high")}>
                                                    {(f.net ?? 0) > 0 ? "+" : (f.net ?? 0) < 0 ? "−" : ""}₹{number(f.net === null ? null : Math.abs(f.net))} Cr
                                                </dd>
                                                <dd className="tabular-nums text-xs text-muted-foreground">Bought {number(f.buy)} · Sold {number(f.sell)}</dd>
                                            </div>
                                        ))}
                                    </dl>
                                </Panel>
                            )}
                            <LatestFilings />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
                        {data.most_traded && data.most_traded.length > 0 && (
                            <Movers title="Most traded" rows={data.most_traded} note="Traded value in the last session, among tracked NSE stocks" />
                        )}
                        <Panel id="sectors" title="Sectors" description="Average of tracked stocks in each sector" info="A simple average of today's change across the stocks Quantara tracks in each sector, so it can differ from NSE's sector indices.">
                            {data.sectors.length === 0 ? <PanelMessage>No sector data yet.</PanelMessage> : (
                                <Table>
                                    <THead><tr><Th>Sector</Th><Th numeric>Stocks</Th><Th numeric>Avg <Term name="pe" /></Th><Th numeric>{day}</Th></tr></THead>
                                    <TBody>
                                        {data.sectors.map(x => (
                                            <Tr key={x.sector}>
                                                <Td className="text-foreground">{x.sector}</Td><Td numeric className="text-muted-foreground">{x.stocks}</Td>
                                                <Td numeric className="text-muted-foreground">{x.avg_pe ?? "—"}</Td><Td numeric className="text-xs"><Change value={x.avg_change_pct} /></Td>
                                            </Tr>
                                        ))}
                                    </TBody>
                                </Table>
                            )}
                        </Panel>
                    </div>

                    <Panel id="themes" info="Each theme's change is the average of its member stocks' change today." title="Themes" description="NSE's thematic baskets, best first. Open one to see its stocks.">
                        {themesError ? <PanelMessage alert onRetry={() => void refetchThemes()}>Couldn't load themes.</PanelMessage>
                            : themes && orderedThemes.length === 0 ? <PanelMessage>Themes unavailable from NSE right now.</PanelMessage>
                            : !themes ? <PanelSkeleton rows={4} /> : (
                            <div className="divide-y divide-border">
                                {orderedThemes.map(t => (
                                    <details key={t.name} className="group">
                                        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-sm text-foreground hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
                                            <span className="flex items-center gap-2">
                                                <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
                                                {t.name} <span className="text-xs text-muted-foreground">{t.members.length} stocks</span>
                                            </span>
                                            {t.avg_change_pct != null && <Change value={t.avg_change_pct} className="text-xs" />}
                                        </summary>
                                        <ul className="grid grid-cols-1 gap-x-6 px-4 pb-3 pl-10 md:grid-cols-2">
                                            {t.members.map(m => (
                                                <li key={m.ticker} className="flex items-center justify-between gap-3 py-1 text-sm">
                                                    <span className="min-w-0 truncate"><StockLink ticker={m.ticker} /> <span className="text-xs text-muted-foreground">{m.name}</span></span>
                                                    {m.change_pct != null && <Change value={m.change_pct} className="shrink-0 text-xs" />}
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                ))}
                            </div>
                        )}
                    </Panel>
                </>
            )}
        </div>
    )
}
