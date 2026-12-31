import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { useMarketRefetch } from "@/hooks/useMarketStatus"

export interface IndexQuote { name: string; last: number | null; change: number | null; change_pct: number | null }
export interface Flow { category: string; date: string | null; buy: number | null; sell: number | null; net: number | null }
export interface Mover { ticker: string; name: string | null; price: number; change_pct: number; turnover?: number | null }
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
