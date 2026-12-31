import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { useMarketRefetch } from "@/hooks/useMarketStatus"

export interface IndexQuote { name: string; last: number | null; change: number | null; change_pct: number | null }
export interface Flow { category: string; date: string | null; buy: number | null; sell: number | null; net: number | null }
export type Size = "large" | "mid" | "small"
export interface Mover {
    ticker: string; name: string | null; price: number; change_pct: number; turnover?: number | null
    market_cap?: number | null; size?: Size | null
}
export interface Sector { sector: string; stocks: number; avg_change_pct: number; avg_pe: number | null }
export interface Overview {
    indices: IndexQuote[] | null
    sector_indices: IndexQuote[] | null
    breadth: { advances: number; declines: number; unchanged: number } | null
    flows: Flow[] | null
    gainers: Mover[]
    losers: Mover[]
    sectors: Sector[]
    most_traded?: Mover[]
    by_size?: Partial<Record<Size, { gainers: Mover[]; losers: Mover[] }>>
    mood?: Mood | null
}
export interface Mood {
    score: number
    zone: "Extreme fear" | "Fear" | "Neutral" | "Greed" | "Extreme greed"
    stocks: number
    parts: { label: string; score: number; detail: string }[]
}

/** Rupees as crore, or lakh crore when huge (₹19.2 L Cr, ₹8,450 Cr). */
export function crore(v: number | null | undefined): string | null {
    if (v == null) return null
    const cr = v / 1e7
    return cr >= 1e5 ? `₹${(cr / 1e5).toFixed(2)} L Cr` : `₹${cr.toLocaleString("en-IN", { maximumFractionDigits: cr >= 100 ? 0 : 1 })} Cr`
}

/** The Indian market today (indices, breadth, flows, movers, sectors). Markets and Home share this one fetch. */
export function useMarketOverview() {
    const refetchInterval = useMarketRefetch()
    return useQuery({
        queryKey: ["market", "overview"],
        queryFn: async () => (await apiClient.get<Overview>("/market/overview")).data,
        refetchInterval,
    })
}
