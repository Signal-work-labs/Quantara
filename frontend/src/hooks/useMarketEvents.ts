import { useQuery } from '@tanstack/react-query';
import apiClient from '@/lib/api';
import type { ReminderInput } from '@/hooks/useReminders';

export interface Earnings { ticker: string; company: string | null; date: string; detail: string | null }
export interface CorporateAction { ticker: string; company: string | null; subject: string | null; kind: string; ex_date: string | null; record_date: string | null }
export interface Ipo {
    symbol: string | null; company: string | null; status: string; start_date: string | null; end_date: string | null
    listing_date: string | null; price: string | null; segment: string | null; subscribed_times: number | null
    document_url?: string | null; analysable?: boolean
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

/** The IPO's next date worth a reminder: it opens, then closes, then lists. */
export function ipoReminder(ipo: Ipo): ReminderInput | null {
    if (!ipo.symbol) return null;
    const name = ipo.company ?? ipo.symbol;
    const next = ([[ipo.start_date, 'opens'], [ipo.end_date, 'closes'], [ipo.listing_date, 'lists']] as const)
        .find(([d]) => d && d >= todayIst());
    return next ? { ticker: ipo.symbol, kind: 'ipo', event_date: next[0]!, label: `${name} IPO ${next[1]}` } : null;
}
