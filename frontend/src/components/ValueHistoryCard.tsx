import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import apiClient from "@/lib/api"
import Panel from "@/components/Panel"
import { Skeleton } from "@/components/ui/feedback"
import { Segmented } from "@/components/ui/tabs"
import { money, pct, tone } from "@/lib/money"

// Returns near zero need a decimal, or the axis reads 0%, -0%, -1%, -1%
const pctTick = (x: number) => {
    const digits = Math.abs(x) < 10 ? 1 : 0
    const r = Number(x.toFixed(digits))
    return r === 0 ? "0%" : `${r.toFixed(digits)}%`  // -0.0 reads as 0
}

interface ValuePoint { day: string; value: number; invested: number; growth: number; benchmark: number | null }
interface ValueSeries { currency: "INR" | "USD"; benchmark: string | null; points: ValuePoint[] }

const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString([], { day: "numeric", month: "short" })
const tooltipStyle = { backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", fontSize: "12px" }

function SeriesChart({ s, view }: { s: ValueSeries; view: "return" | "value" }) {
    const last = s.points[s.points.length - 1]
    const yours = last.growth - 100
    const market = last.benchmark != null ? last.benchmark - 100 : null
    return (
        <div className="space-y-2">
            <p className="text-sm">
                Since {day(s.points[0].day)}: <span className={`font-medium tabular-nums ${tone(yours)}`}>{pct(yours)}</span>
                {market != null && <> against {s.benchmark}'s <span className={`tabular-nums ${tone(market)}`}>{pct(market)}</span></>}
                {s.currency === "USD" && <span className="text-muted-foreground"> · US holdings</span>}
            </p>
            <div className="h-56" role="img" aria-label={`${view === "return" ? "Return" : "Value"} chart, ${s.points.length} days`}>
                <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={s.points} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
                        <XAxis dataKey="day" tickFormatter={day} tick={{ fontSize: 11 }} minTickGap={24} />
                        {view === "return" ? (
                            <>
                                <YAxis domain={["auto", "auto"]} tick={{ fontSize: 11 }} width={44} tickFormatter={v => pctTick(Number(v) - 100)} />
                                <Tooltip contentStyle={tooltipStyle} labelFormatter={l => day(String(l))} formatter={v => pct(Number(v) - 100)} />
                                <Line type="monotone" dataKey="growth" name="Your holdings" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} isAnimationActive={false} />
                                {s.benchmark && <Line type="monotone" dataKey="benchmark" name={s.benchmark} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 3" strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />}
                            </>
                        ) : (
                            <>
                                <YAxis domain={["auto", "auto"]} tick={{ fontSize: 11 }} width={64} tickFormatter={v => money(Number(v), s.currency)} />
                                <Tooltip contentStyle={tooltipStyle} labelFormatter={l => day(String(l))} formatter={v => money(Number(v), s.currency)} />
                                <Line type="monotone" dataKey="value" name="Value" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} isAnimationActive={false} />
                                <Line type="stepAfter" dataKey="invested" name="Invested" stroke="hsl(var(--muted-foreground))" strokeDasharray="4 3" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                            </>
                        )}
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                    </LineChart>
                </ResponsiveContainer>
            </div>
        </div>
    )
}

/** A portfolio's (or all portfolios') value day by day, and its return against the market. */
export default function ValueHistoryCard({ portfolioId }: { portfolioId?: number }) {
    const [view, setView] = useState<"return" | "value">("return")
    const { data, isLoading, isError } = useQuery({
        queryKey: ["valueHistory", portfolioId ?? "all"],
        queryFn: async () =>
            (await apiClient.get<ValueSeries[]>("/portfolio/value-history", { params: portfolioId ? { portfolio_id: portfolioId } : {} })).data,
        staleTime: 15 * 60 * 1000,
    })
    const series = Array.isArray(data) ? data : []
    const ready = series.filter(s => s.points.length >= 2)

    return (
        <Panel id={`value-history-${portfolioId ?? "all"}`} info="Return compounds each day's change with money added or taken out left out, so a new purchase doesn't count as a gain. Compared with the Nifty 50, or the S&P 500 for US holdings." title="Value over time"
            description={view === "return" ? "Return with money added or withdrawn left out, against the market" : "What the holdings were worth each day, and what they cost"}
            action={ready.length > 0 && (
                <Segmented label="Chart" size="xs" value={view} onValueChange={v => setView(v as "return" | "value")}
                    items={[{ value: "return", label: "Return" }, { value: "value", label: "Value" }]} />
            )}>
            <div className="px-4 py-3 space-y-6 text-sm">
                {isLoading ? <Skeleton className="h-48" />
                    : isError || (data && !Array.isArray(data)) ? <p className="text-muted-foreground">Value history unavailable.</p>
                    : ready.length === 0 ? (
                        <p className="text-muted-foreground">
                            {series.length > 0 && series[0].points.length > 0
                                ? `Recording started ${day(series[0].points[0].day)}. The chart fills in after the next trading day.`
                                : "The value is recorded every trading day once holdings have share counts; the chart starts after two days."}
                        </p>
                    ) : ready.map(s => <SeriesChart key={s.currency} s={s} view={view} />)}
            </div>
        </Panel>
    )
}
