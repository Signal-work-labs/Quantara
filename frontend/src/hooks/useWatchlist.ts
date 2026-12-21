import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMarketRefetch } from '@/hooks/useMarketStatus';
import apiClient from '@/lib/api';
import { useAuth } from '@/context/AuthContext';

export interface WatchlistEntry {
    ticker: string;
    name: string;
    price: string;
    price_stale?: boolean;
    cap: string;
    risk: number | null;
    signal: string;
    status: string;
    change_pct: number | null;
}

const KEY = ['watchlist'];

export const useWatchlist = () => {
    const { token } = useAuth();
    const refetchInterval = useMarketRefetch();
    return useQuery({
        // Header widgets mount before sign-in completes; wait for a session
        enabled: !!token,
        refetchInterval,
        queryKey: KEY,
        queryFn: async () => {
            const { data } = await apiClient.get<{ items: WatchlistEntry[] }>('/watchlist/');
            return data.items;
        },
    });
};

/** Add/remove a ticker; the server returns or implies the new list. */
export const useToggleWatch = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ ticker, watched }: { ticker: string; watched: boolean }) => {
            if (watched) {
                await apiClient.delete(`/watchlist/${encodeURIComponent(ticker)}`);
                return null;
            }
            const { data } = await apiClient.post<{ items: WatchlistEntry[] }>('/watchlist/', { ticker });
            return data.items;
        },
        onSuccess: (items, { ticker }) => {
            queryClient.setQueryData<WatchlistEntry[]>(KEY, (prev = []) =>
                items ?? prev.filter(i => i.ticker !== ticker)
            );
            // A newly verified ticker joins the stock universe
            queryClient.invalidateQueries({ queryKey: ['stocks', 'universe'] });
        },
    });
};
