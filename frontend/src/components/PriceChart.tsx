import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Area, AreaChart, Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import DayChange from "@/components/DayChange"
import { Skeleton } from "@/components/ui/feedback"
import { Segmented } from "@/components/ui/tabs"
import { getCurrencySymbol } from "@/lib/currency"
import api from "@/lib/api"

const RANGES = ["1D", "5D", "1M", "6M", "1Y", "5Y"] as const
type Range = (typeof RANGES)[number]
const INTRADAY: readonly Range[] = ["1D", "5D"]
// Dates come as "2026-12-31" or, intraday, "2026-12-31T09:15" in the exchange's local time: read both as UTC and
// format in UTC, so the exchange's clock shows whatever the viewer's time zone.
const asDate = (d: string) => new Date(d.includes("T") ? `${d}:00Z` : `${d}T00:00:00Z`)
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => asDate(d).toLocaleString(undefined, { ...o, timeZone: "UTC" })

interface PriceHistory {
    ticker: string
    range: Range
    points: Point[]
    change_pct: number
}

interface Point { date: string; close: number; open?: number | null; high?: number | null; low?: number | null; volume?: number | null }
type Candle = Point & { range: [number, number] | null; sma20: number | null; sma50: number | null }

function movingAverage(closes: number[], n: number, i: number): number | null {
    if (i + 1 < n) return null
    let sum = 0
    for (let k = i - n + 1; k <= i; k++) sum += closes[k]
    return sum / n
}

function toCandles(points: Point[]): Candle[] {
    const closes = points.map(p => p.close)
    return points.map((p, i) => ({
        ...p,
        range: p.open != null && p.high != null && p.low != null ? [p.low, p.high] : null,
        sma20: movingAverage(closes, 20, i),
        sma50: movingAverage(closes, 50, i),
    }))
}

// One candle: recharts draws the bar from low to high; open and close sit inside it by proportion.
function CandleShape(props: { x?: number; y?: number; width?: number; height?: number; payload?: Candle }) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props
    if (!payload?.range || payload.open == null || payload.high == null || payload.low == null) return null
    const span = payload.high - payload.low || 1
    const at = (v: number) => y + ((payload.high as number) - v) / span * height
    const up = payload.close >= payload.open
    const color = up ? "hsl(var(--q-positive))" : "hsl(var(--q-risk))"
    const top = at(Math.max(payload.open, payload.close))
    const body = Math.max(1, Math.abs(at(payload.open) - at(payload.close)))
    const w = Math.max(1, width * 0.7)
    return (
        <g>
            <line x1={x + width / 2} x2={x + width / 2} y1={y} y2={y + height} stroke={color} strokeWidth={1} />
            <rect x={x + (width - w) / 2} y={top} width={w} height={body} fill={up ? "hsl(var(--card))" : color} stroke={color} strokeWidth={1} />
        </g>
    )
}

export default function PriceChart({ ticker }: { ticker: string }) {
    const [range, setRange] = useState<Range>("1Y")
    const [view, setView] = useState<"line" | "candles">("line")
    const { data, isLoading, isError } = useQuery({
        queryKey: ["priceHistory", ticker, range],
        queryFn: async () => (await api.get<PriceHistory>(`/stocks/${ticker}/history`, { params: { range } })).data,
        enabled: !!ticker,
        staleTime: (INTRADAY.includes(range) ? 2 : 15) * 60 * 1000,
    })
    const sym = getCurrencySymbol(ticker)
    const up = (data?.change_pct ?? 0) >= 0
    const color = up ? "hsl(var(--q-positive))" : "hsl(var(--q-risk))"
    const hasCandles = !!data?.points?.some(p => p.open != null && p.high != null && p.low != null)
    const showCandles = view === "candles" && hasCandles
    const candles = showCandles && data ? toCandles(data.points) : []
    const unit = INTRADAY.includes(range) ? "candle" : range === "5Y" ? "week" : "day"  // candles: 5 minutes on 1D, 15 on 5D
    const maxVolume = Math.max(0, ...candles.map(c => c.volume ?? 0))
    const price = (v: number) => `${sym}${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    const fmtDate = (d: string) => fmt(d, range === "1D" ? { hour: "2-digit", minute: "2-digit" }
        : range === "5Y" || range === "1Y" ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" })
    const fmtWhen = (d: string) => fmt(d, d.includes("T") ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", year: "numeric" })

    return (
        <Card className="bg-card border-border shadow-none rounded-lg">
            <CardHeader className="p-4 pb-2 flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <CardTitle className="text-sm font-semibold flex items-center gap-3">
                    Price
                    {data && <DayChange pct={data.change_pct} className="text-xs normal-case" />}
                    {data && <span className="text-[11px] text-muted-foreground font-normal normal-case">{range === "1D" ? "latest session" : `over ${range}`}</span>}
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                    {hasCandles && <Segmented label="Chart type" size="xs" value={view} onValueChange={setView}
                        items={[{ value: "line", label: "Line" }, { value: "candles", label: "Candles" }]} />}
                    <Segmented label="Chart range" size="xs" value={range} onValueChange={setRange} items={RANGES.map(r => ({ value: r, label: r }))} />
                </div>
            </CardHeader>
            <CardContent className="p-4 pt-0 h-64">
                {isLoading ? (
                    <Skeleton className="h-full" />
                ) : isError || !data ? (
                    <div className="h-full flex items-center justify-center text-xs text-muted-foreground">No price history available for {ticker}.</div>
                ) : showCandles ? (
                    <div className="h-full flex flex-col">
                        <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart data={candles} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap={1}>
                                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} vertical={false} />
                                <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={40} axisLine={false} tickLine={false}
                                    tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                                <YAxis yAxisId="p" domain={["auto", "auto"]} width={60} axisLine={false} tickLine={false}
                                    tickFormatter={(v) => `${sym}${Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
                                    tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                                {/* volume fills the bottom quarter */}
                                <YAxis yAxisId="v" hide domain={[0, maxVolume * 4 || 1]} />
                                <Bar yAxisId="v" dataKey="volume" fill="hsl(var(--chart-2))" opacity={0.25} isAnimationActive={false} />
                                <Bar yAxisId="p" dataKey="range" shape={CandleShape} isAnimationActive={false} />
                                <Line yAxisId="p" dataKey="sma20" stroke="hsl(var(--primary))" strokeWidth={1.25} dot={false} isAnimationActive={false} connectNulls={false} />
                                <Line yAxisId="p" dataKey="sma50" stroke="hsl(var(--q-warning))" strokeWidth={1.25} dot={false} isAnimationActive={false} connectNulls={false} />
                                <Tooltip
                                    cursor={{ fill: "hsl(var(--muted))", opacity: 0.4 }}
                                    content={({ active, payload }) => {
                                        const c = active ? (payload?.[0]?.payload as Candle | undefined) : undefined
                                        if (!c) return null
                                        return (
                                            <div className="rounded-md border border-border bg-card px-2 py-1.5 text-[11px] tabular-nums space-y-0.5">
                                                <div className="text-muted-foreground">{fmtWhen(c.date)}</div>
                                                {c.open != null && <div>Open {price(c.open)} · High {price(c.high ?? c.close)} · Low {price(c.low ?? c.close)}</div>}
                                                <div>Close <span className="font-medium">{price(c.close)}</span>{c.volume ? ` · Volume ${Math.round(c.volume).toLocaleString()}` : ""}</div>
                                                {c.sma20 != null && <div className="text-muted-foreground">20-{unit} avg {price(c.sma20)}{c.sma50 != null ? ` · 50-${unit} ${price(c.sma50)}` : ""}</div>}
                                            </div>
                                        )
                                    }}
                                />
                            </ComposedChart>
                        </ResponsiveContainer>
                        <p className="pt-1 text-[11px] text-muted-foreground flex gap-3">
                            <span><span className="inline-block w-3 h-0.5 align-middle bg-primary mr-1" />20-{unit} average</span>
                            <span><span className="inline-block w-3 h-0.5 align-middle bg-q-warning mr-1" />50-{unit} average</span>
                            <span>Bars: volume</span>
                        </p>
                    </div>
                ) : (
                    <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={data.points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                            <defs>
                                <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={color} stopOpacity={0.25} />
                                    <stop offset="100%" stopColor={color} stopOpacity={0} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} vertical={false} />
                            <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={40} axisLine={false} tickLine={false}
                                tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                            <YAxis domain={["auto", "auto"]} width={60} axisLine={false} tickLine={false}
                                tickFormatter={(v) => `${sym}${Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
                                tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                            <Tooltip
                                contentStyle={{ backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", fontSize: "11px" }}
                                labelFormatter={(d) => fmtWhen(String(d))}
                                formatter={(v) => [`${sym}${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, "Close"]}
                            />
                            <Area type="monotone" dataKey="close" stroke={color} strokeWidth={2} fill="url(#priceFill)" isAnimationActive={false} />
                        </AreaChart>
                    </ResponsiveContainer>
                )}
            </CardContent>
        </Card>
    )
}
