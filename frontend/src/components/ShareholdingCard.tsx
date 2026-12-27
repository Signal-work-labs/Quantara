import type { ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { cn } from "@/lib/utils"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import apiClient from "@/lib/api"

interface Quarter {
    quarter: string; promoter_pct: number; fii_pct: number | null; dii_pct: number | null
    mf_pct: number | null; retail_pct: number | null; shareholders: number | null
}
type Key = "promoter_pct" | "fii_pct" | "dii_pct" | "mf_pct" | "retail_pct"

const ROWS: [Key, ReactNode][] = [
    ["promoter_pct", <Term name="promoters" />], ["fii_pct", <>Foreign institutions (<Term name="fii" />)</>], ["dii_pct", <>Domestic institutions (<Term name="dii" />)</>],
    ["mf_pct", "of which mutual funds"], ["retail_pct", "Retail & others"],
]
const label = (q: string) => new Date(`${q}T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "2-digit" })
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}%`)

/** Who owns the company, quarter by quarter, from its NSE shareholding filings (NSE stocks only). */
export default function ShareholdingCard({ ticker }: { ticker: string }) {
    const { data, isLoading } = useQuery({
        queryKey: ["shareholding", ticker],
        queryFn: async () => (await apiClient.get<Quarter[]>(`/stocks/${ticker}/shareholding`)).data,
        enabled: ticker.endsWith(".NS"),
        staleTime: 6 * 60 * 60 * 1000,
        retry: false,
    })
    if (!ticker.endsWith(".NS")) return null
    if (isLoading) return <p role="status" className="mb-4 text-xs text-muted-foreground">Reading shareholding filings…</p>
    if (!data?.length) return null
    const quarters = [...data].reverse()  // oldest first, left to right
    const [latest, previous] = data
    const change = (key: Key) => (latest[key] !== null && previous?.[key] != null ? latest[key]! - previous[key]! : null)

    return (
        <section aria-label="Shareholding pattern" className="bg-card border border-border rounded-lg p-4">
            <h2 className="text-sm font-semibold text-foreground mb-3">Shareholding pattern</h2>
            <Table bleed>
                <THead><tr>
                    <Th>Holder</Th>
                    {quarters.map(q => <Th key={q.quarter} numeric>{label(q.quarter)}</Th>)}
                    <Th numeric>QoQ change</Th>
                </tr></THead>
                <TBody>
                    {ROWS.map(([key, name]) => {
                        const delta = change(key)
                        return (
                            <Tr key={key}>
                                <Td rowHeader className={cn("whitespace-nowrap", key === "mf_pct" ? "pl-8 text-xs text-muted-foreground" : "text-foreground")}>{name}</Td>
                                {quarters.map(q => <Td key={q.quarter} numeric>{pct(q[key])}</Td>)}
                                <Td numeric className={cn("font-semibold", delta === null || Math.abs(delta) < 0.005 ? "text-muted-foreground" : delta > 0 ? "text-q-risk-low" : "text-q-risk-high")}>
                                    {delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(2)}`}
                                </Td>
                            </Tr>
                        )
                    })}
                </TBody>
            </Table>
            {latest.shareholders !== null && (
                <p className="mt-3 text-xs text-muted-foreground">
                    {latest.shareholders.toLocaleString("en-IN")} shareholders as of {label(latest.quarter)}
                    {previous?.shareholders ? ` (${latest.shareholders >= previous.shareholders ? "+" : ""}${(latest.shareholders - previous.shareholders).toLocaleString("en-IN")} in the quarter)` : ""}.
                    {" "}From the company's NSE shareholding filings; change is in percentage points.
                </p>
            )}
        </section>
    )
}
