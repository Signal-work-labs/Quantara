import { useQuery } from '@tanstack/react-query';
import apiClient from '@/lib/api';
import type { ReminderInput } from '@/hooks/useReminders';

export interface Earnings { ticker: string; company: string | null; date: string; detail: string | null }
export interface CorporateAction { ticker: string; company: string | null; subject: string | null; kind: string; ex_date: string | null; record_date: string | null }
export interface Ipo {
    symbol: string | null; company: string | null; status: string; start_date: string | null; end_date: string | null
    listing_date: string | null; price: string | null; segment: string | null; subscribed_times: number | null
    document_url?: string | null; analysable?: boolean
    filing_id?: string | null  // SEBI's number for the prospectus: /ipos/filing/:id
}
/** Each list is null when NSE (or the IPO source) didn't answer. */
export interface MarketEvents { earnings: Earnings[] | null; corporate_actions: CorporateAction[] | null; ipos: Ipo[] | null }

export const useMarketEvents = () => useQuery({
    queryKey: ['market', 'events'],
    queryFn: async () => (await apiClient.get<MarketEvents>('/market/events')).data,
    staleTime: 10 * 60 * 1000,
});

export const ipoSeries = (ipo: Pick<Ipo, 'segment'>) => ((ipo.segment ?? '').toUpperCase().includes('SME') ? 'SME' : 'EQ');
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** A reminder for the day an upcoming IPO opens; none once it has opened. */
export function ipoReminder(ipo: Ipo): ReminderInput | null {
    if (!ipo.symbol) return null;
    const name = ipo.company ?? ipo.symbol;
    // Only before it opens: once bidding has started there's nothing to be reminded of (the reminder comes the afternoon before)
    return ipo.start_date && ipo.start_date > todayIst()
        ? { ticker: ipo.symbol, kind: 'ipo', event_date: ipo.start_date, label: `${name} IPO opens` } : null;
}

/** A listing of the last 90 days. issue_price is NSE's previous close on listing day (a demerger's base price). */
export interface ListedIpo {
    symbol: string; company: string | null; listing_date: string; issue_price: number; listing_open: number
    listing_close: number; listing_gain_pct: number; price: number | null; return_pct: number | null
}
export const useListedIpos = () => useQuery({
    queryKey: ['market', 'ipos', 'listed'],
    queryFn: async () => (await apiClient.get<ListedIpo[] | null>('/market/ipos/listed')).data,
    staleTime: 30 * 60 * 1000,
});

export interface Check { name: string; ok: boolean | null }
export interface FigurePair { shares: string | null; amount: string | null }
/** Read from the prospectus. Figures are as printed (in amount_unit); a missing one wasn't found in the text. */
export interface IpoFiling {
    company: string; document_url: string; filed: string; pages: number
    listed: { symbol: string; listing_date: string } | null
    timeline: { key: string; label: string; date: string; page: number }[]
    sources: Record<string, number>
    face_value?: number; exchanges?: string[]; sme?: boolean; promoters: string[]; lead_managers: string[]
    registrar?: { name: string; allotment_url: string }
    amount_unit: string | null
    offer: { fresh: FigurePair; offer_for_sale: FigurePair; total: FigurePair }
    objects: { purpose: string; amount: string | null }[]
    financials: { periods: string[]; rows: { name: string; values: (string | null)[] }[] }
    kpis: { name: string; values: (string | null)[] }[]
    peers: { name: string; eps: string | null; pe: string | null; ronw: string | null; nav: string | null }[]
    reservation: { category: string; share: string }[]
    promoter_holding: { pre_offer_pct: string | null; post_offer_pct: string | null }
    checks: Check[]
    eps?: { period: string | null; basic: string | null }  // the latest full year's basic EPS, as printed
    derived?: { name: string; values: (string | null)[] }[]  // growth, margins and debt, worked out from financials
    flags?: { tone: 'good' | 'warn'; text: string; page: number | null }[]
}
export const useIpoFiling = (id: string) => useQuery({
    queryKey: ['market', 'ipos', 'filing', id],
    queryFn: async () => (await apiClient.get<IpoFiling>(`/market/ipos/filings/${encodeURIComponent(id)}`)).data,
    staleTime: 60 * 60 * 1000,
    retry: false,
});

/** NSE's issue data, served at once (no prospectus read, no AI): see GET /market/ipos/{symbol}/issue. */
export interface IssueFacts {
    lot_shares: number | null; start_date: string | null; end_date: string | null
    timeline: { key: string; label: string; date: string }[]
    subscription: Record<string, number>
    price_range: string | null; fresh_issue_crore: number | null; offer_for_sale_crore: number | null
    face_value: string | null; issue_type: string | null; lead_managers: string | null
    registrar: string | null; registrar_address: string | null; registrar_contact: string | null
    anchor_report_url: string | null; rhp_url: string | null
}

export function useIssueFacts(symbol: string, series: "EQ" | "SME", enabled: boolean) {
    return useQuery({
        queryKey: ["ipoIssue", symbol, series], enabled, retry: false, staleTime: 10 * 60 * 1000,
        queryFn: async () => (await apiClient.get<IssueFacts>(`/market/ipos/${encodeURIComponent(symbol)}/issue`, { params: { series } })).data,
    })
}
