import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
import { cleanTickerDisplay } from "@/lib/currency"
import DayChange from "@/components/DayChange"
import { Button } from "@/components/ui/button"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"

interface Result {
    ticker: string; name: string | null; sector: string | null; market_cap: number | null
    quarter_end: string; filed_at: string; consolidated: boolean
    revenue: number | null; profit: number | null; eps: number | null
    revenue_yoy_pct: number | null; profit_yoy_pct: number | null; revenue_qoq_pct: number | null; profit_qoq_pct: number | null
    pdf_url: string | null
}

const crore = (v: number | null) => (v === null ? "—" : `₹${(v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`)
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
// Tiny bases make huge percentages meaningless for a leaderboard
const MIN_LEADER_PROFIT = 10 * 1e7

function Leaders({ title, rows }: { title: string; rows: Result[] }) {
    return (
        <div className="rounded-lg border border-border p-4">
            <h3 className="text-sm font-semibold text-foreground mb-2">{title}</h3>
            {rows.length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
            <ul className="space-y-1">
                {rows.map(r => (
                    <li key={r.ticker} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 truncate"><Link to={`/research/${r.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(r.ticker)}</Link> <span className="text-xs text-muted-foreground">{crore(r.profit)}</span></span>
                        <DayChange pct={r.profit_yoy_pct} className="text-xs shrink-0" />
                    </li>
                ))}
            </ul>
        </div>
    )
}

/** Results declared this season: leaderboards, sectors and every company's growth. */
export default function DeclaredResults({ only, query = "" }: { only: Set<string> | null; query?: string }) {
    const { data, isLoading, isError } = useQuery({
        queryKey: ["market", "earnings"],
        queryFn: async () => (await apiClient.get<Result[]>("/market/earnings")).data,
        staleTime: 10 * 60 * 1000,
    })
    if (isLoading) return <p className="p-4 text-sm text-muted-foreground">Loading declared results…</p>
    if (isError || !data) return <p role="alert" className="p-4 text-sm text-muted-foreground">Could not load declared results.</p>

    const q = query.trim().toLowerCase()
    const rows = data.filter(r => (!only || only.has(r.ticker)) && (!q || r.ticker.toLowerCase().includes(q) || (r.name ?? "").toLowerCase().includes(q)))
    const ranked = rows.filter(r => r.profit_yoy_pct !== null && (r.profit ?? 0) >= MIN_LEADER_PROFIT)
        .sort((a, b) => (b.profit_yoy_pct ?? 0) - (a.profit_yoy_pct ?? 0))
    const sectors = new Map<string, { n: number; up: number; growth: number[] }>()
    for (const r of rows) {
        if (!r.sector) continue
        const s = sectors.get(r.sector) ?? { n: 0, up: 0, growth: [] }
        s.n++
        if (r.profit_yoy_pct !== null) { s.growth.push(r.profit_yoy_pct); if (r.profit_yoy_pct > 0) s.up++ }
        sectors.set(r.sector, s)
    }
    const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
    const sectorRows = [...sectors.entries()].map(([name, s]) => ({ name, ...s, median: median(s.growth) }))
        .sort((a, b) => (b.median ?? -Infinity) - (a.median ?? -Infinity))

    if (rows.length === 0) {
        return <p className="p-4 text-sm text-muted-foreground">No declared results yet. Results are collected for about 2,600 NSE stocks over a day, so this fills in as they're checked.</p>
    }
    return (
        <div className="space-y-4 p-4">
            <p className="text-xs text-muted-foreground">{rows.length} companies declared in the last 45 days. Growth compares the quarter with the same quarter last year (YoY) and the quarter before (QoQ). Leaderboards skip companies with profit under ₹10 Cr.</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Leaders title="Biggest profit growth (YoY)" rows={ranked.slice(0, 8)} />
                <Leaders title="Biggest profit declines (YoY)" rows={ranked.slice(-8).reverse().filter(r => (r.profit_yoy_pct ?? 0) < 0)} />
            </div>
            {sectorRows.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-border">
                    <Table>
                        <THead><tr><Th>Sector</Th><Th numeric>Declared</Th><Th numeric>Profit up YoY</Th><Th numeric>Median profit growth</Th></tr></THead>
                        <TBody>{sectorRows.map(s => (
                            <Tr key={s.name}>
                                <Td rowHeader className="text-foreground">{s.name}</Td>
                                <Td numeric className="text-muted-foreground">{s.n}</Td>
                                <Td numeric className="text-muted-foreground">{s.growth.length ? `${s.up} of ${s.growth.length}` : "—"}</Td>
                                <Td numeric><DayChange pct={s.median} className="text-xs" /></Td>
                            </Tr>
                        ))}</TBody>
                    </Table>
                </div>
            )}
            <div className="overflow-hidden rounded-lg border border-border">
                <Table label="Declared results">
                    <THead><tr>
                        <Th>Filed</Th><Th sticky>Stock</Th><Th>Quarter</Th><Th numeric>Revenue</Th><Th numeric>YoY</Th><Th numeric>Profit</Th>
                        <Th numeric>YoY</Th><Th numeric>QoQ</Th><Th><span className="sr-only">Filing</span></Th>
                    </tr></THead>
                    <TBody>{rows.slice(0, 400).map(r => (
                        <Tr key={r.ticker}>
                            <Td className="whitespace-nowrap text-muted-foreground">{day(r.filed_at)}</Td>
                            <Td sticky><Link to={`/research/${r.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(r.ticker)}</Link><div className="max-w-[180px] truncate text-xs text-muted-foreground">{r.name}</div></Td>
                            <Td className="whitespace-nowrap text-muted-foreground">{day(r.quarter_end)}{r.consolidated ? "" : " · standalone"}</Td>
                            <Td numeric className="text-foreground">{crore(r.revenue)}</Td>
                            <Td numeric><DayChange pct={r.revenue_yoy_pct} className="text-xs" /></Td>
                            <Td numeric className="text-foreground">{crore(r.profit)}</Td>
                            <Td numeric><DayChange pct={r.profit_yoy_pct} className="text-xs" /></Td>
                            <Td numeric><DayChange pct={r.profit_qoq_pct} className="text-xs" /></Td>
                            <Td>{r.pdf_url && <Button asChild variant="link" size="xs"><a href={r.pdf_url} target="_blank" rel="noreferrer">PDF</a></Button>}</Td>
                        </Tr>
                    ))}</TBody>
                </Table>
            </div>
        </div>
    )
}
