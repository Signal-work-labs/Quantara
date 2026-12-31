import { useQuery } from "@tanstack/react-query"
import api from "@/lib/api"
import { cn } from "@/lib/utils"

interface PriceHistory { points: { close: number }[]; change_pct: number }

/** The last month's closes as a small line, green if up and red if down. Decorative: the figures sit beside it. */
export default function Sparkline({ ticker, className, labelled = false }: { ticker: string; className?: string; labelled?: boolean }) {
    const { data } = useQuery({
        queryKey: ["priceHistory", ticker, "1M"],
        queryFn: async () => (await api.get<PriceHistory>(`/stocks/${encodeURIComponent(ticker)}/history`, { params: { range: "1M" } })).data,
        staleTime: 15 * 60 * 1000,
        retry: false,
    })
    const closes = Array.isArray(data?.points) ? data.points.map(p => p.close) : []
    if (closes.length < 2) return <span aria-hidden="true" className={cn("block h-8", className)} />
    const lo = Math.min(...closes), span = Math.max(...closes) - lo || 1
    const line = closes.map((c, i) => `${(i / (closes.length - 1)) * 100},${28 - ((c - lo) / span) * 26}`).join(" ")
    const up = closes[closes.length - 1] >= closes[0]
    const svg = (
        <svg aria-hidden="true" viewBox="0 0 100 30" preserveAspectRatio="none"
            className={cn("block h-8 w-full", up ? "text-q-risk-low" : "text-q-risk-high", !labelled && className)}>
            <polygon points={`0,30 ${line} 100,30`} fill="currentColor" opacity={0.1} />
            <polyline points={line} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
    )
    // Next to a day's change, say this line is the month, so a red line on a green day isn't a contradiction
    return labelled ? (
        <div className={cn("flex items-end gap-1.5", className)}>
            <div className="min-w-0 flex-1">{svg}</div>
            <span className="shrink-0 text-[10px] font-medium text-muted-foreground" title="Last month's closing prices">1M</span>
        </div>
    ) : svg
}
