import { useQuery } from '@tanstack/react-query';
import apiClient from '@/lib/api';

type ScoreWeights = { research: number; signal: number; risk_alignment: number; macro_fit: number }

interface RecommendationResponse {
    recommendations: Array<{
        ticker: string;
        rank: number;
        scores: {
            research_score: number;
            signal_score: number;
            risk_alignment_score: number;
            macro_fit_score: number;
            final_score: number;
        };
        explanation: string;
        reasoning_metadata: Record<string, unknown>;
        verdict?: string | null;
        you?: { action: string; note: string; held: boolean } | null;
    }>;
    total_count: number;
    user_risk_level: string;
}

export const useRecommendations = (options = {}) => {
    return useQuery({
        queryKey: ['recommendations'],
        queryFn: async () => {
            const { data } = await apiClient.get<RecommendationResponse>('/recommendations');

            // Transform backend recommendations to frontend Opportunity format
            return data.recommendations.map(r => ({
                ticker: r.ticker,
                sector: (r.reasoning_metadata.stock_sector as string | null | undefined) ?? null,
                risk: Number(r.reasoning_metadata.risk_score),
                research: Math.round(r.scores.research_score),
                signal: r.scores.signal_score > 70 ? 'up' : 'right' as "up" | "up-right" | "right" | "down",
                score: r.scores.final_score,
                rank: r.rank,
                factors: r.scores,
                weights: r.reasoning_metadata.score_weights as ScoreWeights | undefined,
                alignment: `${r.scores.risk_alignment_score.toFixed(1)}%`,
                you: r.you ?? null,
            }));
        },
        ...options
    });
};
