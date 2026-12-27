import type { ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import api from "@/lib/api"
import { cleanTickerDisplay, isIndianAsset } from "@/lib/currency"

type Field = "pe_ratio" | "roe_pct" | "revenue_cagr_3y_pct" | "profit_margin_pct" | "dividend_yield_pct"

interface PeerRow extends Record<Field, number | null> {
    ticker: string
    name: string
    market_cap: number | null
}

interface PeerTableData {
    group: string
    kind: "industry" | "sector"
    rows: PeerRow[]
    medians: Partial<Record<Field, number>>
    total: number
}

const COLUMNS: { field: Field; label: ReactNode; pct: boolean }[] = [
    { field: "pe_ratio", label: <Term name="pe" />, pct: false },
    { field: "roe_pct", label: <Term name="roe" />, pct: true },
    { field: "revenue_cagr_3y_pct", label: "Sales growth 3Y", pct: true },
    { field: "profit_margin_pct", label: "Net margin", pct: true },
    { field: "dividend_yield_pct", label: <Term name="dividendYield">Div. yield</Term>, pct: true },
]

const figure = (v: number | null | undefined, pct: boolean) => (v == null ? "—" : `${v.toFixed(1)}${pct ? "%" : ""}`)
const cap = (v: number | null, indian: boolean) => v == null ? "—" : indian
    ? `₹${(v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`
    : `$${(v / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1 })}B`

/** The stock beside the largest companies in its industry (or sector when the industry is small), with the group's medians. */
export default function PeerTable({ ticker }: { ticker: string }) {
    const { data, isLoading, isError } = useQuery({
        queryKey: ["peers", ticker],
        queryFn: async () => (await api.get<PeerTableData>(`/stocks/${ticker}/peers`)).data,
        enabled: !!ticker,
        staleTime: 15 * 60 * 1000,
        retry: false,
    })
    const indian = isIndianAsset(ticker)
    const rows = Array.isArray(data?.rows) ? data.rows : []
    const description = data?.group
        ? `Largest of ${data.total} companies in its ${data.kind}, ${data.group}; the median is over all of them`
        : "Its figures beside the largest companies like it"
    return (
        <Panel id="peers" info="Companies in the same industry, or sector when the industry is small, with the same figures side by side." title="Peers" description={description}>
            {isLoading ? <PanelSkeleton rows={5} /> : isError || !rows.length ? (
                <PanelMessage>No peer group for this stock: too few companies of size share its industry or sector.</PanelMessage>
            ) : (
                <Table label={`${cleanTickerDisplay(ticker)} and its peers`} className="mb-2">
                    <THead>
                        <tr>
                            <Th sticky>Company</Th>
                            <Th numeric><Term name="marketCap" /></Th>
                            {COLUMNS.map(c => <Th key={c.field} numeric>{c.label}</Th>)}
                        </tr>
                    </THead>
                    <TBody>
                        {rows.map((r, i) => (
                            <Tr key={r.ticker} className={i === 0 ? "font-medium [&>td]:bg-muted [&>th]:bg-muted" : undefined} aria-current={i === 0 ? "true" : undefined}>
                                <Td sticky rowHeader>
                                    {i === 0 ? <span className="text-foreground">{cleanTickerDisplay(r.ticker)}</span>
                                        : <Link to={`/research/${r.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(r.ticker)}</Link>}
                                    <div className="max-w-[180px] truncate text-xs font-normal text-muted-foreground">{r.name}</div>
                                </Td>
                                <Td numeric>{cap(r.market_cap, indian)}</Td>
                                {COLUMNS.map(c => <Td key={c.field} numeric>{figure(r[c.field], c.pct)}</Td>)}
                            </Tr>
                        ))}
                        <Tr className="text-muted-foreground">
                            <Td sticky rowHeader>Median</Td>
                            <Td numeric />
                            {COLUMNS.map(c => <Td key={c.field} numeric>{figure(data?.medians?.[c.field], c.pct)}</Td>)}
                        </Tr>
                    </TBody>
                </Table>
            )}
        </Panel>
    )
}
