import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/feedback"
import { Download } from "lucide-react"
import { Button } from "@/components/ui/button"
import api from "@/lib/api"
import { exportToCsv } from "@/lib/export"
import { Segmented } from "@/components/ui/tabs"

interface ResultQuarter {
    quarter_end: string
    revenue: number | null
    profit: number | null
    margin_pct: number | null
    revenue_yoy_pct: number | null
    profit_yoy_pct: number | null
}

interface ResultsHistory {
    ticker: string
    consolidated: boolean
    quarters: ResultQuarter[]
    years?: (Omit<ResultQuarter, "quarter_end"> & { year_end: string })[]
}

type View = "quarters" | "years"
const VIEWS = [{ value: "quarters", label: "Quarterly" }, { value: "years", label: "Yearly" }] as const

const axisTick = { fontSize: 10, fill: "hsl(var(--muted-foreground))" }
const crore = (v: number) => `₹${(v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`
const quarter = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" })
// The year a company's books close in: March 2024 is FY24
const fiscal = (d: string) => `FY${d.slice(2, 4)}`
const yoy = (pct: number | null) => pct === null ? null : `${pct >= 0 ? "+" : ""}${pct.toFixed(0)}% YoY`

// Rupees in crore, as filed; one row per quarter or year, oldest first
function download(ticker: string, view: View, rows: ResultQuarter[]) {
    const cr = (v: number | null) => v === null ? null : (v / 1e7).toFixed(2)
    exportToCsv(`${ticker}-${view === "years" ? "yearly" : "quarterly"}-results.csv`, rows.map(q => ({
        ...q, revenue: cr(q.revenue), profit: cr(q.profit),
    })), [
        { key: "quarter_end", label: view === "years" ? "Year end" : "Quarter end" },
        { key: "revenue", label: "Sales (₹ Cr)" },
        { key: "profit", label: "Profit (₹ Cr)" },
        { key: "margin_pct", label: "Net margin %" },
        { key: "revenue_yoy_pct", label: "Sales YoY %" },
        { key: "profit_yoy_pct", label: "Profit YoY %" },
    ])
}

/** Quarterly sales and profit with the net margin over them: is the business growing, and keeping what it sells? */
export default function ResultsChart({ ticker }: { ticker: string }) {
    const { data, isLoading, isError } = useQuery({
        queryKey: ["resultsHistory", ticker],
        queryFn: async () => (await api.get<ResultsHistory>(`/stocks/${ticker}/results`)).data,
        enabled: !!ticker,
        staleTime: 60 * 60 * 1000,
        retry: false,
    })
    const [view, setView] = useState<View>("quarters")
    const years = Array.isArray(data?.years) ? data.years.map(y => ({ ...y, quarter_end: y.year_end })) : []
    const rows = view === "years" && years.length ? years : data?.quarters
    const shown: View = rows === years ? "years" : "quarters"
    const label = shown === "years" ? fiscal : quarter
    const latest = rows?.at(-1)
    const points = rows?.map(q => ({
        ...q,
        label: label(q.quarter_end),
        revenueCr: q.revenue === null ? null : q.revenue / 1e7,
        profitCr: q.profit === null ? null : q.profit / 1e7,
    }))

    return (
        <Card className="bg-card border-border shadow-none rounded-lg">
            <CardHeader className="p-4 pb-2 space-y-0 flex flex-row items-start justify-between gap-3">
                <CardTitle className="text-sm font-semibold flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    Sales and profit
                    {latest && (
                        <span className="text-[11px] text-muted-foreground font-normal tabular-nums">
                            {label(latest.quarter_end)}:
                            {latest.revenue !== null && ` sales ${crore(latest.revenue)}${yoy(latest.revenue_yoy_pct) ? ` (${yoy(latest.revenue_yoy_pct)})` : ""}`}
                            {latest.profit !== null && ` · profit ${crore(latest.profit)}${yoy(latest.profit_yoy_pct) ? ` (${yoy(latest.profit_yoy_pct)})` : ""}`}
                            {latest.margin_pct !== null && ` · margin ${latest.margin_pct.toFixed(1)}%`}
                        </span>
                    )}
                </CardTitle>
                <div className="flex shrink-0 items-center gap-2">
                    {years.length >= 2 && <Segmented label="Results period" size="xs" value={shown} onValueChange={setView} items={VIEWS} />}
                    {data && rows?.length ? (
                        <Button variant="outline" size="sm" onClick={() => download(data.ticker, shown, rows)}>
                            <Download aria-hidden="true" />CSV
                        </Button>
                    ) : null}
                </div>
            </CardHeader>
            <CardContent className="p-4 pt-0">
                <div className="h-64">
                    {isLoading ? (
                        <Skeleton className="h-full" />
                    ) : isError || !points?.length ? (
                        <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                            No quarterly results for {ticker}: it needs NSE filings.
                        </div>
                    ) : (
                        <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart data={points} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} vertical={false} />
                                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={axisTick} />
                                <YAxis yAxisId="cr" width={56} axisLine={false} tickLine={false} tick={axisTick}
                                    tickFormatter={(v) => `${Number(v) < 0 ? "−" : ""}₹${Math.abs(Number(v)).toLocaleString("en-IN", { notation: "compact", maximumFractionDigits: 1 })}`} />
                                <YAxis yAxisId="pct" orientation="right" width={36} axisLine={false} tickLine={false} tick={axisTick}
                                    tickFormatter={(v) => `${v}%`} />
                                <Tooltip
                                    contentStyle={{ backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", fontSize: "11px" }}
                                    formatter={(v, name, item) => {
                                        if (v == null) return ["—", name]
                                        if (name === "Net margin") return [`${Number(v).toFixed(1)}%`, name]
                                        const p = item.payload as ResultQuarter
                                        const change = yoy(name === "Sales" ? p.revenue_yoy_pct : p.profit_yoy_pct)
                                        return [`${crore(Number(v) * 1e7)}${change ? ` (${change})` : ""}`, name]
                                    }}
                                />
                                <Legend wrapperStyle={{ fontSize: "11px" }} iconSize={8} />
                                <Bar yAxisId="cr" dataKey="revenueCr" name="Sales" fill="hsl(var(--chart-2))" opacity={0.45} isAnimationActive={false} />
                                <Bar yAxisId="cr" dataKey="profitCr" name="Profit" fill="hsl(var(--primary))" isAnimationActive={false} />
                                <Line yAxisId="pct" type="linear" dataKey="margin_pct" name="Net margin" stroke="hsl(var(--chart-3))"
                                    strokeWidth={1.5} dot={{ r: 2 }} connectNulls={false} isAnimationActive={false} />
                            </ComposedChart>
                        </ResponsiveContainer>
                    )}
                </div>
                {points?.length ? (
                    <p className="mt-2 text-[11px] text-muted-foreground">
                        From NSE {data?.consolidated ? "consolidated" : "standalone"} {shown === "years" ? "audited yearly results" : "quarterly filings"}. Profit is for the period, minority interest included; YoY compares {shown === "years" ? "the year before" : "the same quarter a year before"}.{shown === "years" && " A year with no filing on NSE is left out."}
                    </p>
                ) : null}
            </CardContent>
        </Card>
    )
}
