import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/feedback"
import { Segmented } from "@/components/ui/tabs"
import api from "@/lib/api"

const RANGES = ["1Y", "3Y", "5Y"] as const
type Range = (typeof RANGES)[number]

interface ValuationHistory {
    ticker: string
    range: Range
    points: { date: string; pe: number | null; eps: number | null; pb?: number | null; stand_in?: boolean }[]
    median_pe: number | null
    median_pb?: number | null
    weekly: boolean
    note: string
}

const axisTick = { fontSize: 10, fill: "hsl(var(--muted-foreground))" }

const METRICS = [{ value: "pe", label: "P/E" }, { value: "pb", label: "P/B" }] as const
type Metric = (typeof METRICS)[number]["value"]

/** P/E (with the trailing-year EPS behind it) or P/B over time against its own median: is it cheap for itself? */
export default function ValuationChart({ ticker }: { ticker: string }) {
    const [range, setRange] = useState<Range>("5Y")
    const [metric, setMetric] = useState<Metric>("pe")
    const label = metric === "pe" ? "P/E" : "P/B"
    const { data, isLoading, isError } = useQuery({
        queryKey: ["valuationHistory", ticker, range],
        queryFn: async () => (await api.get<ValuationHistory>(`/stocks/${ticker}/valuation`, { params: { range } })).data,
        enabled: !!ticker,
        staleTime: 15 * 60 * 1000,
        retry: false,
    })
    const latest = data?.points?.findLast(p => p[metric] != null)?.[metric] ?? null
    const median = (metric === "pe" ? data?.median_pe : data?.median_pb) ?? null
    const vsMedian = latest !== null && median ? (latest / median - 1) * 100 : null
    // Stand-in P/E points draw dashed; each run shares its edge points with the solid line so the two join up
    const points = data?.points?.map((p, i, all) => {
        if (metric === "pb") return { ...p, ratio: p.pb ?? null, standIn: null }
        const near = p.stand_in || all[i - 1]?.stand_in || all[i + 1]?.stand_in
        return { ...p, ratio: p.stand_in ? null : p.pe, standIn: near ? p.pe : null }
    })
    const hasRatio = points?.some(p => p.ratio !== null || p.standIn !== null)
    const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "2-digit" })

    return (
        <Card className="bg-card border-border shadow-none rounded-lg">
            <CardHeader className="p-4 pb-2 flex-row items-center justify-between space-y-0 gap-3">
                <CardTitle className="text-sm font-semibold flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    {label} ratio
                    {latest !== null && <span className="text-xs font-medium tabular-nums normal-case">{latest.toFixed(1)} now</span>}
                    {median != null && (
                        <span className="text-[11px] text-muted-foreground font-normal normal-case tabular-nums">
                            median {median.toFixed(1)} over {range}
                            {vsMedian !== null && ` · ${Math.abs(vsMedian).toFixed(0)}% ${vsMedian >= 0 ? "above" : "below"}`}
                        </span>
                    )}
                </CardTitle>
                <div className="flex gap-2">
                    <Segmented label="Ratio" size="xs" value={metric} onValueChange={setMetric} items={[...METRICS]} />
                    <Segmented label={`${label} range`} size="xs" value={range} onValueChange={setRange} items={RANGES.map(r => ({ value: r, label: r }))} />
                </div>
            </CardHeader>
            <CardContent className="p-4 pt-0">
                {hasRatio ? (
                    <p className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                        <span><span className="mr-1 inline-block h-0.5 w-4 align-middle bg-primary" aria-hidden="true" />
                            {metric === "pe" ? "P/E (numbers on the left)" : "Price over book value per share, from the latest balance sheet"}</span>
                        {metric === "pe" && <span><span className="mr-1 inline-block size-2.5 align-middle" style={{ backgroundColor: "hsl(var(--chart-2) / 0.25)" }} aria-hidden="true" />Earnings per share over 12 months, to show how they moved (hover for figures)</span>}
                    </p>
                ) : null}
                <div className="h-64">
                    {isLoading ? (
                        <Skeleton className="h-full" />
                    ) : isError || !hasRatio ? (
                        <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                            No {label} history for {ticker}: it needs NSE filings with {metric === "pe" ? "earnings" : "a balance sheet"}.
                        </div>
                    ) : (
                        <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart data={points} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} vertical={false} />
                                <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={40} axisLine={false} tickLine={false} tick={axisTick} />
                                <YAxis yAxisId="pe" domain={["auto", "auto"]} width={40} axisLine={false} tickLine={false} tick={axisTick} />
                                {/* Two number scales read as one: EPS keeps its own scale but shows only its shape */}
                                <YAxis yAxisId="eps" orientation="right" hide />
                                <Tooltip
                                    contentStyle={{ backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", fontSize: "11px" }}
                                    labelFormatter={(d) => `${data?.weekly ? "Week of " : ""}${new Date(`${d}T00:00:00Z`).toLocaleDateString()}`}
                                    formatter={(v, name) => v == null ? ["—", name] : name === "EPS (12 months)" ? [`₹${Number(v).toFixed(2)}`, name] : [Number(v).toFixed(1), name]}
                                />
                                {metric === "pe" && <Bar yAxisId="eps" dataKey="eps" name="EPS (12 months)" fill="hsl(var(--chart-2))" opacity={0.25} isAnimationActive={false} />}
                                {median != null && (
                                    <ReferenceLine yAxisId="pe" y={median} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4"
                                        label={{ value: `Median ${median.toFixed(1)}`, position: "insideTopLeft", fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                                )}
                                <Line yAxisId="pe" type="monotone" dataKey="ratio" name={label} stroke="hsl(var(--primary))" strokeWidth={2} dot={false} isAnimationActive={false} />
                                {points?.some(p => p.standIn !== null) && (
                                    <Line yAxisId="pe" type="monotone" dataKey="standIn" name="P/E (older year)" stroke="hsl(var(--primary))"
                                        strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                                )}
                            </ComposedChart>
                        </ResponsiveContainer>
                    )}
                </div>
                {hasRatio ? <p className="mt-2 text-[11px] text-muted-foreground">{data?.note} Gaps: {metric === "pe" ? "no recent filing, or a loss" : "no recent balance sheet, or negative equity"}.</p> : null}
            </CardContent>
        </Card>
    )
}
