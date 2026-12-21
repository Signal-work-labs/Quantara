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
    points: { date: string; pe: number | null; eps: number | null; stand_in?: boolean }[]
    median_pe: number | null
    weekly: boolean
    note: string
}

const axisTick = { fontSize: 10, fill: "hsl(var(--muted-foreground))" }

/** P/E over time against its own median, with the trailing-year EPS behind it: is it cheap for itself? */
export default function ValuationChart({ ticker }: { ticker: string }) {
    const [range, setRange] = useState<Range>("5Y")
    const { data, isLoading, isError } = useQuery({
        queryKey: ["valuationHistory", ticker, range],
        queryFn: async () => (await api.get<ValuationHistory>(`/stocks/${ticker}/valuation`, { params: { range } })).data,
        enabled: !!ticker,
        staleTime: 15 * 60 * 1000,
        retry: false,
    })
    const latest = data?.points?.findLast(p => p.pe !== null)?.pe ?? null
    const vsMedian = latest !== null && data?.median_pe ? (latest / data.median_pe - 1) * 100 : null
    // Stand-in points draw dashed; each run shares its edge points with the solid line so the two join up
    const points = data?.points?.map((p, i, all) => {
        const near = p.stand_in || all[i - 1]?.stand_in || all[i + 1]?.stand_in
        return { ...p, pe: p.stand_in ? null : p.pe, peStandIn: near ? p.pe : null }
    })
    const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "2-digit" })

    return (
        <Card className="bg-card border-border shadow-none rounded-lg">
            <CardHeader className="p-4 pb-2 flex-row items-center justify-between space-y-0 gap-3">
                <CardTitle className="text-sm font-semibold flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    P/E ratio
                    {latest !== null && <span className="text-xs font-medium tabular-nums normal-case">{latest.toFixed(1)} now</span>}
                    {data?.median_pe != null && (
                        <span className="text-[11px] text-muted-foreground font-normal normal-case tabular-nums">
                            median {data.median_pe.toFixed(1)} over {range}
                            {vsMedian !== null && ` · ${Math.abs(vsMedian).toFixed(0)}% ${vsMedian >= 0 ? "above" : "below"}`}
                        </span>
                    )}
                </CardTitle>
                <Segmented label="P/E range" size="xs" value={range} onValueChange={setRange} items={RANGES.map(r => ({ value: r, label: r }))} />
            </CardHeader>
            <CardContent className="p-4 pt-0">
                {data?.points?.length ? (
                    <p className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                        <span><span className="mr-1 inline-block h-0.5 w-4 align-middle bg-primary" aria-hidden="true" />P/E (numbers on the left)</span>
                        <span><span className="mr-1 inline-block size-2.5 align-middle bg-muted-foreground/25" aria-hidden="true" />Earnings per share over 12 months, to show how they moved (hover for figures)</span>
                    </p>
                ) : null}
                <div className="h-64">
                    {isLoading ? (
                        <Skeleton className="h-full" />
                    ) : isError || !data?.points?.length ? (
                        <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                            No P/E history for {ticker}: it needs NSE filings with earnings.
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
                                    labelFormatter={(d) => `${data.weekly ? "Week of " : ""}${new Date(`${d}T00:00:00Z`).toLocaleDateString()}`}
                                    formatter={(v, name) => v == null ? ["—", name] : name === "EPS (12 months)" ? [`₹${Number(v).toFixed(2)}`, name] : [Number(v).toFixed(1), name]}
                                />
                                <Bar yAxisId="eps" dataKey="eps" name="EPS (12 months)" fill="hsl(var(--muted-foreground))" opacity={0.25} isAnimationActive={false} />
                                {data.median_pe != null && (
                                    <ReferenceLine yAxisId="pe" y={data.median_pe} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4"
                                        label={{ value: `Median ${data.median_pe.toFixed(1)}`, position: "insideTopLeft", fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                                )}
                                <Line yAxisId="pe" type="monotone" dataKey="pe" name="P/E" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} isAnimationActive={false} />
                                {points?.some(p => p.stand_in) && (
                                    <Line yAxisId="pe" type="monotone" dataKey="peStandIn" name="P/E (older year)" stroke="hsl(var(--primary))"
                                        strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                                )}
                            </ComposedChart>
                        </ResponsiveContainer>
                    )}
                </div>
                {data?.points?.length ? <p className="mt-2 text-[11px] text-muted-foreground">{data.note} Gaps: no recent filing, or a loss.</p> : null}
            </CardContent>
        </Card>
    )
}
