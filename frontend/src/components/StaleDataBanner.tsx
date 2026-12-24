import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, ShieldCheck } from "lucide-react"
import apiClient from "@/lib/api"
import { timeAgo } from "@/lib/utils"
import { useAuth } from "@/context/AuthContext"
import { useMarketRefetch } from "@/hooks/useMarketStatus"

interface DataHealth {
    prices_updated_at: string | null
    prices_stale: boolean
    directory_updated_at: string | null
    directory_stale: boolean
    nse_open?: boolean
    quote_lag_seconds?: number | null
    source_refusing?: boolean
}

const LAG_WARN_SECONDS = 5 * 60

function useDataHealth() {
    const { token } = useAuth()
    return useQuery({
        queryKey: ["dataHealth"],
        queryFn: async () => (await apiClient.get<DataHealth>("/market/data-health")).data,
        refetchInterval: useMarketRefetch(),
        enabled: !!token, // after the session is restored, like AlertsBell; earlier calls just 401
    })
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
        <span className={`hidden lg:inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 font-mono text-xs ${stale
            ? "border-q-warning/40 bg-q-warning/10 text-q-warning" : "border-border bg-muted/50 text-muted-foreground"}`}>
            {stale ? <AlertTriangle className="size-3.5" aria-hidden="true" /> : <ShieldCheck className="size-3.5 text-q-risk-low" aria-hidden="true" />}
            NSE · BSE · AMFI · {stale ? "stale since " : "as of "}{asOf(data.prices_updated_at)} IST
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
