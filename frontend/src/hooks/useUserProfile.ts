import { useQuery } from '@tanstack/react-query';
import apiClient from '@/lib/api';

export interface UserProfile {
    id: number;
    email: string;
    risk_level: string | null;
    volatility_tolerance: number | null;
    investment_horizon: number | null; // months
    sector_preferences: Record<string, number> | null; // sector -> 1 for a preferred one
    plan?: "free" | "premium";
    features?: string[]; // what the plan unlocks: kosh, mcp, email_alerts
    is_admin?: boolean;
}

/** The signed-in user's risk profile; Account invalidates it on save. */
export const useUserProfile = () => useQuery({
    queryKey: ['userProfile'],
    queryFn: async () => (await apiClient.get<UserProfile>('/users/me')).data,
});

/** Sectors the user marked as preferred on Account. */
export const usePreferredSectors = (): Set<string> => {
    const { data } = useUserProfile();
    return new Set(Object.entries(data?.sector_preferences ?? {}).filter(([, v]) => v > 0).map(([k]) => k));
};

/** Whether the signed-in user's plan unlocks `feature` (backend app.core.plans.PLANS); undefined until known. The server enforces it. */
export function useFeature(feature: "kosh" | "mcp" | "email_alerts"): boolean | undefined {
    const { data } = useUserProfile();
    return data?.features ? data.features.includes(feature) : undefined;
}
