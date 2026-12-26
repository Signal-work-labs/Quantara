import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '@/lib/api';

export const CITY_TIERS = ['Tier 1 (Metro)', 'Tier 2 (Emerging Metro)', 'Tier 3 (Urban Center)'] as const;
export const HEALTH_CONDITIONS = {
    diabetes: 'Diabetes', hypertension: 'High blood pressure', heart: 'Heart disease', thyroid: 'Thyroid disorder',
    asthma: 'Asthma', cancer: 'Cancer history',
} as const;

export interface Dependent { relation: 'child' | 'parent' | 'sibling'; age: number }

/** The household the cover plan works from; money in rupees (income and loans a year, expenses and EMIs a month). */
export interface ProtectionProfile {
    age: number;
    income: number;
    dependents: number;
    marital_status: 'Single' | 'Married';
    occupation: string;
    city_tier: (typeof CITY_TIERS)[number];
    home_loan: number;
    other_loans: number;
    monthly_expenses: number;
    existing_life_cover: number;
    existing_health_cover: number;
    liquid_savings: number;
    spouse_income: number;
    spouse_age: number;
    dependent_details: Dependent[];
    parents_health_cover: number;
    loan_emi: number;
    existing_ci_cover: number;
    existing_pa_cover: number;
    home_loan_years_left: number;
    employer_benefits: string[];
    lifestyle_risks: string[];
    health_conditions: (keyof typeof HEALTH_CONDITIONS)[];
    height_cm: number;
    weight_kg: number;
}

export interface Cover { recommended: number; existing: number; gap: number }
export interface Insight { severity: 'critical' | 'warning' | 'info'; code: string; title: string; detail: string }

export interface Strategy {
    life: {
        human_life_value: number; annual_income_replaced: number; liabilities: number; education_corpus: number;
        savings: number; total_need: number; existing: number; gap: number; estimated_annual_premium_for_gap: number;
    };
    health: {
        recommended_cover: number; base_policy: number; super_top_up: number; existing: number; gap: number;
        gap_plan: { id: string | null; cover: number; annual_premium: number }; notes: string[];
    };
    critical_illness: Cover;
    personal_accident: Cover;
    parents_health: { count: number; eldest_age: number; recommended_cover: number; existing: number; gap: number; estimated_annual_premium: number } | null;
    affordability: {
        annual_income: number; premium_budget: number; estimated_annual_premium: number; premium_to_income_ratio: number;
        annual_surplus: number; emergency_fund_target: number;
        tax: { year: string; marginal_rate_pct: number; health_saving: number; life_saving_up_to: number };
    };
    score: number;
    rating: 'Optimal' | 'Adequate' | 'Vulnerable' | 'High Risk';
    insights: Insight[];
    picks: { term_id: string | null; term_cover: number; term_premium: number; health_id: string | null; health_cover: number; health_premium: number };
}

export interface Protection {
    profile: ProtectionProfile | null;
    saved_on: string | null;
    suggested: { age: number | null; monthly_expenses: number | null; liquid_savings: number | null };
    strategy: Strategy | null;
}

/** A new profile starts from what Quantara already knows: age and expenses from the retirement goal, savings from portfolios. */
export function startingProfile(p: Protection): ProtectionProfile {
    return p.profile ?? {
        age: p.suggested.age ?? 30, income: 0, dependents: 0, marital_status: 'Single', occupation: '', city_tier: 'Tier 1 (Metro)',
        home_loan: 0, other_loans: 0, monthly_expenses: p.suggested.monthly_expenses ?? 0, existing_life_cover: 0,
        existing_health_cover: 0, liquid_savings: p.suggested.liquid_savings ?? 0, spouse_income: 0, spouse_age: 0,
        dependent_details: [], parents_health_cover: 0, loan_emi: 0, existing_ci_cover: 0, existing_pa_cover: 0,
        home_loan_years_left: 0, employer_benefits: [], lifestyle_risks: [], health_conditions: [], height_cm: 0, weight_kg: 0,
    }
}

const KEY = ['protection'];

export const useProtection = () => useQuery({
    queryKey: KEY,
    queryFn: async () => (await apiClient.get<Protection>('/protection')).data,
});

export const useSaveProtection = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (profile: ProtectionProfile) => (await apiClient.put<Protection>('/protection', profile)).data,
        onSuccess: data => {
            queryClient.setQueryData(KEY, data);
            queryClient.invalidateQueries({ queryKey: [...KEY, 'options'] });
            queryClient.invalidateQueries({ queryKey: [...KEY, 'family'] });
        },
    });
};

/** ₹ in lakh and crore, as insurance is quoted: ₹2.68 Cr, ₹45.0L, ₹42,800. */
export function lakhs(value: number): string {
    const n = Math.abs(value);
    if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
    if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)}L`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

// ---- Plans, insurers, family, calculators and snapshots (the rest of what ShieldIQ did)

export type CoverType = 'term_life' | 'health' | 'critical_illness' | 'personal_accident';
export interface PlanOption {
    id: string; type: CoverType; name: string; insurer: string; structure: string; features: string[]; trade_offs: string[];
    exclusions: string[]; waiting_period: string; clarity_score: number; best_for: string;
    cover: number; annual_premium: number; monthly_premium: number; note: string | null; recommended: boolean;
}
export interface PlanType {
    type: CoverType; label: string; cover: number; cover_rationale: string; options: PlanOption[];
    recommended_id: string | null; recommendation_reason: string;
}
export interface MeasureValue { id: string; value: number }
/** How one figure is scored: 0 at `worst`, full marks at `best`, straight line between, worth `weight` points */
export interface MeasureScale { id: string; weight: number; worst: number; best: number }
interface Ranked { insurer: string; score: number; rank: number; strengths: MeasureValue[]; watch_out: MeasureValue | null; solvency_ratio: number; offices: number }
export interface LifeInsurer extends Ranked {
    claims_handled: number; paid_by_number_pct: number; paid_by_amount_pct: number; settled_within30_days_pct: number;
    complaints_per10k_policies: number; three_year: { paid_by_amount_pct: number; settled_within30_days_pct: number };
}
export interface HealthInsurer extends Ranked {
    claims_handled: number; paid_pct: number; repudiated_pct: number; incurred_claims_ratio_pct: number; complaints_per10k_policies: number;
    three_year: { paid_pct: number; repudiated_pct: number };
}
export interface GeneralHealthInsurer {
    insurer: string; retail_health_premium_cr: number; retail_claims_ratio_pct: number; retail_claims_ratio_pct3y: number;
    solvency_ratio: number; offices: number; government_owned: boolean;
}
export interface PlanOptions {
    types: PlanType[];
    insurers: {
        source: { period: string; three_year_period: string; publisher: string; documents: string; url: string };
        life: LifeInsurer[]; health: HealthInsurer[]; adjustments: string[]; general_health: GeneralHealthInsurer[];
        measures: { life: MeasureScale[]; health: MeasureScale[] };
    };
    disclaimer: string;
}
export interface FamilyMember {
    id: string; role: 'you' | 'spouse' | 'child' | 'parent' | 'sibling'; age: number | null; age_assumed: boolean; earning: boolean;
    not_needed: { type: CoverType; reason: string }[]; notes: string[];
}
export interface FamilyPolicy {
    id: string; type: CoverType; buy_as: 'own_policy' | 'family_floater' | 'senior_policy'; covers: string[]; cover: number; existing: number;
    annual_premium: number; status: 'buy' | 'covered'; priority: 'essential' | 'recommended' | 'optional'; in_strategy: boolean;
    reason: string; look_for: { feature: string; why: string }[];
}
export interface FamilyPlan {
    members: FamilyMember[]; policies: FamilyPolicy[]; total_annual_premium: number; additional_annual_premium: number;
    share_of_household_income: number;
}
export interface Snapshot { id: string; name: string; saved_on: string; score: number; rating: string; life_gap: number; health_gap: number; annual_premium: number }

export const usePlanOptions = (enabled: boolean) => useQuery({
    queryKey: [...KEY, 'options'], enabled,
    queryFn: async () => (await apiClient.get<PlanOptions>('/protection/options')).data,
});
export const useFamilyPlan = (enabled: boolean) => useQuery({
    queryKey: [...KEY, 'family'], enabled,
    queryFn: async () => (await apiClient.get<FamilyPlan>('/protection/family')).data,
});
export const useSnapshots = () => useQuery({
    queryKey: [...KEY, 'snapshots'],
    queryFn: async () => (await apiClient.get<Snapshot[]>('/protection/snapshots')).data,
});
export const useSaveSnapshot = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string) => (await apiClient.post<Snapshot>('/protection/snapshots', { name })).data,
        onSuccess: () => queryClient.invalidateQueries({ queryKey: [...KEY, 'snapshots'] }),
    });
};
export const useDeleteSnapshot = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: string) => { await apiClient.delete(`/protection/snapshots/${id}`); },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: [...KEY, 'snapshots'] }),
    });
};
/** One of the calculators: life (human life value), health (cover planner) or risk ("what if"). */
export const useCalculator = <T,>(kind: 'life' | 'health' | 'risk') => useMutation({
    mutationFn: async (body: Record<string, unknown>) => (await apiClient.post<T>(`/protection/calculators/${kind}`, body)).data,
});

// ---- AI: written plan, calculator explanations, a profile from a description, a policy PDF read

export interface WrittenPlan {
    summary: string;
    priorities: { title: string; action: string; rationale: string; urgency: 'high' | 'medium' | 'low' }[];
    watchouts: string[];
}
export interface Explanation { summary: string; drivers: { factor: string; effect: string }[]; what_ifs: string[] }
export type ProfileDraft = { [K in keyof ProtectionProfile]?: ProtectionProfile[K] | null } & {
    dependent_details: { relation: Dependent['relation']; age: number | null }[]; notes: string[];
};
export interface PolicyRead {
    terms: {
        is_insurance_policy: boolean; policy_name: string | null; insurer: string | null;
        policy_type: 'term_life' | 'health' | 'critical_illness' | 'personal_accident' | 'savings_or_ulip' | 'other';
        sum_assured: number | null; annual_premium: number | null; policy_term_years: number | null; plain_summary: string;
        key_benefits: string[]; exclusions: string[]; waiting_periods: string[]; sub_limits: string[]; red_flags: string[];
    };
    fit: { category: 'life' | 'health'; gap: number; covers_pct: number; remaining_gap: number; summary: string } | null;
}

export const useWrittenPlan = () => useMutation({
    mutationFn: async () => (await apiClient.post<WrittenPlan>('/protection/ai/plan')).data,
});
export const useExplain = () => useMutation({
    mutationFn: async (body: { calculator: 'life' | 'health' | 'risk'; inputs: Record<string, unknown>; result: Record<string, unknown> }) =>
        (await apiClient.post<Explanation>('/protection/ai/explain', body)).data,
});
export const useDescribe = () => useMutation({
    mutationFn: async (description: string) => (await apiClient.post<ProfileDraft>('/protection/ai/describe', { description })).data,
});
export const useReadPolicy = () => useMutation({
    mutationFn: async (file: File) => {
        const form = new FormData();
        form.append('file', file);
        return (await apiClient.post<PolicyRead>('/protection/ai/policy', form, { timeout: 120000 })).data;
    },
});

/** The form with a description's draft laid over it: only what the description stated replaces a value. */
export function applyDraft(p: ProtectionProfile, d: ProfileDraft): ProtectionProfile {
    const out: ProtectionProfile = { ...p };
    for (const [k, v] of Object.entries(d)) {
        if (v === null || v === undefined || k === 'notes' || (Array.isArray(v) && v.length === 0)) continue;
        (out as unknown as Record<string, unknown>)[k] = v;
    }
    if (d.dependent_details.length) out.dependent_details = d.dependent_details.map(x => ({ relation: x.relation, age: x.age ?? 0 }));
    return out;
}
