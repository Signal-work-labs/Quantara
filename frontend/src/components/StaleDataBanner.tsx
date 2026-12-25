import { AlertTriangle, ShieldCheck } from "lucide-react"
import { timeAgo } from "@/lib/utils"
import { useDataHealth, type MarketState } from "@/hooks/useDataHealth"

const LAG_WARN_SECONDS = 5 * 60

const STATE: Record<MarketState, { label: string; open: boolean }> = {
    open: { label: "NSE open", open: true },
    pre_open: { label: "NSE opens 9:15", open: false },
    closed: { label: "NSE closed for the day", open: false },
    holiday: { label: "NSE closed · holiday", open: false },
    weekend: { label: "NSE closed · weekend", open: false },
}

/** Whether NSE is trading right now: green dot while open, grey otherwise. */
export function MarketStateBadge() {
    const { data } = useDataHealth()
    const st = data?.market_state && STATE[data.market_state]
    if (!st) return null
    return (
        <span role="status" className={`hidden sm:inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium ${st.open
            ? "border-q-risk-low/30 bg-q-risk-low/10 text-q-risk-low" : "border-border bg-muted/50 text-muted-foreground"}`}>
            <span className={`size-2 rounded-full ${st.open ? "bg-q-risk-low animate-pulse" : "bg-muted-foreground/60"}`} aria-hidden="true" />
            {st.label}
        </span>
    )
}

const asOf = (iso: string) => new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
})

/** The header's freshness chip: where prices come from and when they last updated, amber once they're stale. */
export function DataFreshness() {
    const { data } = useDataHealth()
    if (!data?.prices_updated_at) return null
    const stale = data.prices_stale
    return (
        <span className={`hidden lg:inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 tabular-nums text-xs ${stale
            ? "border-q-warning/40 bg-q-warning/10 text-q-warning" : "border-border bg-muted/50 text-muted-foreground"}`}>
            {stale ? <AlertTriangle className="size-3.5" aria-hidden="true" /> : <ShieldCheck className="size-3.5 text-q-risk-low" aria-hidden="true" />}
            NSE · BSE · AMFI · {stale ? "stale since " : data.market_state && data.market_state !== "open" ? "last close " : "as of "}{asOf(data.prices_updated_at)} IST
        </span>
    )
}

/** Says so when a background job has stopped, instead of letting old prices pass for live ones. */
export default function StaleDataBanner() {
    const { data } = useDataHealth()
    // In market hours, held and watched prices are checked every minute; if Yahoo's latest trades are well behind
    // the clock, say so rather than let them pass for live
    if (!data) return null
    const behind = data.nse_open && (data.quote_lag_seconds ?? 0) > LAG_WARN_SECONDS ? Math.round((data.quote_lag_seconds ?? 0) / 60) : 0
    if (!data.prices_stale && !data.directory_stale && !behind) return null
    return (
        <div role="alert" className="flex items-center gap-2 px-4 py-2 text-xs bg-q-warning/10 text-q-warning border-b border-q-warning/30 shrink-0">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            <span>
                {behind && !data.prices_stale
                    ? `Prices are running about ${behind} minutes behind the market: that's how late our price source is delivering trades right now.`
                    : data.prices_stale && data.source_refusing
                    ? "Our live price source isn't answering right now, so prices are NSE's last closing prices and may be a day old. They update by themselves once it answers again."
                    : data.prices_stale && data.prices_updated_at
                    ? `Prices last updated ${timeAgo(data.prices_updated_at)}, so prices, risk and verdicts may be out of date. If the computer was asleep, they catch up within 15 minutes of waking; if this stays, restart the backend.`
                    : "The stock list hasn't refreshed in over two days; new listings may be missing."}
            </span>
        </div>
    )
}
