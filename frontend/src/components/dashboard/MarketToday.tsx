import { Link } from "react-router-dom"
import { ArrowRight } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Change } from "@/components/ui/data"
import { Notice } from "@/components/ui/feedback"
import { useMarketStatus } from "@/hooks/useMarketStatus"
import { changePct, indexLevel } from "@/lib/format"
import { cn } from "@/lib/utils"
import { tone } from "@/lib/money"
import Sparkline from "@/components/ui/Sparkline"

function IndexCard({ label, source, value, change, note, ticker }: {
    label: string; source: string; value: number | null | undefined; change?: number | null; note?: string; ticker?: string
}) {
    return (
        <li className={cn("rounded-xl border border-border bg-card p-4", ticker && change ? (change > 0 ? "bg-gradient-to-b from-q-risk-low/10 to-card to-70%" : "bg-gradient-to-b from-q-risk-high/10 to-card to-70%") : "")}>
            <div className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                    <span className="block font-display text-sm font-semibold uppercase leading-tight text-foreground">{label}</span>
                    <span className="block tabular-nums text-xs text-muted-foreground">{source}</span>
                </span>
                {change != null && <Change value={change} className={cn("shrink-0 rounded px-1.5 py-0.5 tabular-nums text-xs", change > 0 ? "bg-q-risk-low/10" : change < 0 ? "bg-q-risk-high/10" : "bg-muted")} />}
            </div>
            {value == null
                ? <p className="mt-3 text-sm text-muted-foreground">Not available right now</p>
                : <p className={cn("mt-3 font-display text-2xl font-semibold tabular-nums", ticker && change ? tone(change) : "text-foreground")}>{indexLevel(value)}</p>}
            {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
            {ticker && <Sparkline ticker={ticker} className="mt-2" labelled />}
        </li>
    )
}

const vixNote = (v: number | null | undefined) =>
    v === null || v === undefined ? undefined : v < 15 ? "Calm: small swings expected" : v < 22 ? "Normal swings expected" : "Nervous: big swings expected"

/** What changed: the benchmarks and volatility gauges, one card each. */
export default function MarketToday() {
    const { data, isError } = useMarketStatus()
    const india = data?.india_market
    const us = data?.us_market
    const open = india?.status === "OPEN"
    return (
        <section aria-labelledby="market-today" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <h2 id="market-today" className="text-xl font-semibold text-foreground">What changed</h2>
                    {india && <Badge variant={open ? "positive" : "neutral"} dot>NSE {open ? "open" : "closed"}</Badge>}
                </div>
                <Link to="/markets" className="inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline">
                    Markets overview<ArrowRight className="size-4" aria-hidden="true" />
                </Link>
            </div>
            {isError ? <Notice tone="warning">Market prices are unavailable right now.</Notice> : (
                <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                    <IndexCard label={india?.index_name ?? "NIFTY 50"} source={open ? "NSE · live" : "NSE close"} value={india?.index_value} change={changePct(india?.index_change)} ticker="^NSEI" />
                    <IndexCard label={india?.secondary_index_name ?? "SENSEX"} source={open ? "BSE · live" : "BSE close"} value={india?.secondary_index_value} change={changePct(india?.secondary_index_change)} ticker="^BSESN" />
                    <IndexCard label="India VIX" source="NSE volatility" value={india?.vix} note={vixNote(india?.vix)} />
                    <IndexCard label={us?.index_name ?? "S&P 500"} source={us?.status === "OPEN" ? "US · live" : "US close"} value={us?.index_value} change={changePct(us?.index_change)} ticker="^GSPC" />
                    <IndexCard label="US VIX" source="CBOE volatility" value={data?.vix?.value} change={data?.vix?.change_percent} note={vixNote(data?.vix?.value)} />
                </ul>
            )}
        </section>
    )
}
