import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { useAuth } from "@/context/AuthContext"
import { useMarketRefetch } from "@/hooks/useMarketStatus"

export type MarketState = "open" | "pre_open" | "closed" | "holiday" | "weekend"

export interface DataHealth {
    prices_updated_at: string | null
    prices_stale: boolean
    directory_updated_at: string | null
    directory_stale: boolean
    nse_open?: boolean
    market_state?: MarketState
    last_session?: string | null // YYYY-MM-DD: the NSE session "today's" moves belong to
    quote_lag_seconds?: number | null
    source_refusing?: boolean
}

export function useDataHealth() {
    const { token } = useAuth()
    return useQuery({
        queryKey: ["dataHealth"],
        queryFn: async () => (await apiClient.get<DataHealth>("/market/data-health")).data,
        refetchInterval: useMarketRefetch(),
        enabled: !!token, // after the session is restored, like AlertsBell; earlier calls just 401
    })
}

const istToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })

/** What to call a day's move: "Today" when NSE traded today, else the session's date ("24 Dec"), so a holiday
 *  or weekend doesn't pass the last session's move off as today's. */
export function useSessionLabel(): string {
    const { data } = useDataHealth()
    const last = data?.last_session
    if (!last || last === istToday()) return "Today"
    return new Date(`${last}T00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
}
