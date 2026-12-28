import type { GoalKind } from '@/lib/goalPlans';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMarketRefetch } from '@/hooks/useMarketStatus';
import apiClient from '@/lib/api';

export interface PortfolioPosition {
    ticker: string;
    weight: number; // 0-1
    shares?: number;
    cost_basis?: number;
}

/** Units of one AMFI mutual fund scheme. */
export interface PortfolioFund {
    scheme_code: number;
    name: string;
    units: number;
    cost_basis: number; // per unit
}

export interface Portfolio {
    id: number;
    name: string;
    description: string | null;
    initial_investment: number;
    positions: PortfolioPosition[];
    funds: PortfolioFund[];
    created_at: string;
    updated_at: string;
}

export type PortfolioInput = Pick<Portfolio, 'name' | 'description' | 'initial_investment' | 'positions'> & {
    funds?: Omit<PortfolioFund, 'name'>[];
};

export interface FundMatch {
    scheme_code: number;
    name: string;
    nav: number;
}

/** The AMFI scheme each imported row means (null: no single scheme fits, or a listed ETF that stays a stock). */
/** Every fund in a CAMS/KFintech consolidated account statement, matched to schemes; the PDF isn't stored. */
export const importCas = async (file: File, password: string) => {
    const body = new FormData();
    body.append('file', file);
    body.append('password', password);
    return (await apiClient.post<{ funds: PortfolioFund[]; skipped: string[] }>('/portfolio/funds/cas', body)).data;
};

export const matchFunds = async (rows: { isin: string | null; name: string }[]) =>
    (await apiClient.post<{ matches: (FundMatch | null)[] }>('/portfolio/funds/match', { funds: rows })).data.matches;

const KEY = ['portfolios'];

export const usePortfolios = () => {
    return useQuery({
        queryKey: KEY,
        queryFn: async () => {
            const { data } = await apiClient.get<{ portfolios: Portfolio[] }>('/portfolio/');
            return data.portfolios;
        },
    });
};

/** Create when `id` is absent, otherwise replace the portfolio's fields and positions. */
export const useSavePortfolio = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, ...body }: PortfolioInput & { id?: number }) => {
            const { data } = id
                ? await apiClient.put<Portfolio>(`/portfolio/${id}`, body)
                : await apiClient.post<Portfolio>('/portfolio/', body);
            return data;
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
    });
};

export const useDeletePortfolio = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: number) => {
            await apiClient.delete(`/portfolio/${id}`);
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
    });
};

export interface HoldingPerformance {
    kind: 'stock' | 'fund'; // a fund's ticker is its AMFI scheme code and its price the NAV
    ticker: string;
    name: string;
    sector: string | null;
    currency: 'USD' | 'INR';
    shares: number;
    avg_cost: number;
    price: number | null;
    market_value: number | null;
    cost_value: number;
    unrealized_pnl: number | null;
    unrealized_pnl_pct: number | null;
    day_change: number | null;
    weight_by_value: number | null;
    price_date?: string | null; // funds: the day of the NAV used
}

export interface CurrencyTotals {
    currency: 'USD' | 'INR';
    market_value: number;
    cost_value: number;
    unrealized_pnl: number;
    unrealized_pnl_pct: number | null;
    day_change: number;
    sector_allocation: Record<string, number>;
}

export interface PortfolioPerformance {
    portfolio_id: number;
    holdings: HoldingPerformance[];
    totals: CurrencyTotals[];
    prices_as_of: string | null;
    weight_only_tickers: string[];
}

export const usePortfolioPerformance = (id: number) => {
    const refetchInterval = useMarketRefetch();
    return useQuery({
        queryKey: ['portfolioPerformance', id],
        queryFn: async () => (await apiClient.get<PortfolioPerformance>(`/portfolio/${id}/performance`)).data,
        refetchInterval,
    });
};

export interface HoldingUpdate {
    kind: 'signal' | 'alert' | 'transcript' | 'results' | 'verdict' | 'event';
    day: string; // YYYY-MM-DD
    text: string;
    tone: 'good' | 'bad' | 'neutral';
    upcoming: boolean;
}

export interface PortfolioUpdates {
    portfolio_id: number;
    name: string;
    performance: PortfolioPerformance;
    updates: Record<string, HoldingUpdate[]>; // by ticker; holdings with nothing new are absent
}

/** Every portfolio valued now, with the last week's news and the next two weeks' events per holding. */
export const usePortfolioUpdates = () => {
    const refetchInterval = useMarketRefetch();
    return useQuery({
        queryKey: ['portfolioUpdates'],
        queryFn: async () => (await apiClient.get<{ portfolios: PortfolioUpdates[] }>('/portfolio/updates')).data.portfolios,
        refetchInterval,
    });
};

export interface BalanceFlag {
    kind: 'stock' | 'sector' | 'mix' | 'verdict' | 'elsewhere';
    title: string;
    detail: string;
    currency: 'USD' | 'INR';
    ticker: string | null;
    amount: number | null; // how much to sell to get back under the limit
}

export interface TargetMix {
    equity: number;
    debt: number;
    cash: number;
    gold: number;
    max_stock: number; // one company, % of the portfolio
    max_sector: number;
    is_default?: boolean; // not saved yet: the risk profile's starting point
    basis?: string | null; // for a default: whose starting point it is, and why
}

export interface Trade {
    action: 'sell' | 'add';
    asset_class: string;
    amount: number;
    currency: 'USD' | 'INR';
    ticker: string | null;
    name: string | null;
    reason: string;
    gain: number | null; // profit (negative: loss) the sale realises, before tax
    held_in?: string[]; // all-portfolios view: the portfolios holding it
    short_term_gain?: number | null; // from tradebook buy dates; null without one
    long_term_gain?: number | null;
    wait_until?: string | null; // part of it turns long-term by then: waiting cuts the tax
    shares?: number | null; // a stock or ETF sell: whole shares to sell; null for funds
}

export interface PortfolioBalance {
    portfolio_id: number | null; // null: all portfolios together
    flags: BalanceFlag[];
    mix: Record<string, Record<string, number>>; // currency -> equity / debt / cash / gold -> %
    target: TargetMix;
    plan: Trade[]; // rupee holdings only
    plan_tax?: number | null; // extra tax this year if every sale is made; null unless the tradebook covers them
    exemption_left?: number | null; // long-term gains still tax-free this financial year
    exposures?: { name: string; ticker: string | null; direct: number; via_funds: number; funds: string[]; pct: number }[];
    funds_looked_through?: string[]; // funds whose holdings are counted
    funds_not_looked_through?: string[]; // held funds with no holdings yet
    holdings_as_of?: string | null; // oldest fund portfolio date among those counted
    overlaps?: { fund_a: string; fund_b: string; pct: number; shared: string[] }[]; // pairs of your funds owning the same stocks
    risk_level: string | null;
}

/** Flags against the target mix, and the sells and adds that get back to it; `newMoney` is invested first. */
export const usePortfolioBalance = (id: number | 'all', newMoney = 0) => {
    return useQuery({
        queryKey: ['portfolioBalance', id, newMoney],
        queryFn: async () => (await apiClient.get<PortfolioBalance>(id === 'all' ? '/portfolio/balance' : `/portfolio/${id}/balance`,
            { params: newMoney ? { new_money: newMoney } : {} })).data,
        placeholderData: prev => prev, // keep the plan on screen while a new amount loads
    });
};

export interface SipPlan {
    monthly: number;
    years: number;
    target: TargetMix; // the mix the SIP aims at: yours, eased toward debt near retirement
    basis: string;
    classes: { asset_class: string; target_pct: number; amount: number; picks: SipHolding[]; skipped: SipHolding[]; suggestions: SipHolding[] }[];
}

/** A holding (or suggested fund) with its track record against its peers; return fields null without one. */
export interface SipHolding {
    kind: 'stock' | 'fund';
    code: string;
    name: string;
    amount: number;
    return_pct: number | null; // compound per year over `years`
    peer_median: number | null;
    years: number | null;
    peers: string | null; // who it's compared with
    overlap?: string | null; // a fund much like another you hold
    chosen?: boolean; // the fund you chose for this class (through the assistant); takes the whole class
}

/** Where a monthly retirement SIP goes across your target mix and the funds you hold (under the balance key, so a
 * saved target mix refreshes it). */
export const useSipPlan = (monthly: number, years: number) => {
    return useQuery({
        queryKey: ['portfolioBalance', 'sip', monthly, years],
        queryFn: async () => (await apiClient.get<SipPlan>('/portfolio/sip-plan', { params: { monthly, years } })).data,
        enabled: monthly > 0 && years >= 0,
        placeholderData: prev => prev,
    });
};

export interface DividendHolding {
    ticker: string;
    name: string;
    currency: 'INR' | 'USD';
    shares: number;
    per_share: number; // paid over the last 12 months
    income: number; // per_share × the shares held now
    yield_pct: number | null;
    payments: number;
    last_ex_date: string;
}

export interface DividendIncome {
    totals: { currency: 'INR' | 'USD'; income: number; yield_pct: number | null; yield_on_cost: number | null }[];
    payers: DividendHolding[]; // biggest income first
    non_payers: string[];
    upcoming: { ticker: string; name: string; ex_date: string; per_share: number; amount: number; subject: string }[];
    funds: number; // growth plans, left out
}

/** What your stocks paid over the last 12 months across every portfolio, and dividends declared but not yet ex. */
export const useDividends = () => {
    return useQuery({
        queryKey: ['dividends'],
        queryFn: async () => (await apiClient.get<DividendIncome>('/portfolio/dividends')).data,
        staleTime: 60 * 60 * 1000,
    });
};

export interface Laggard {
    kind: 'stock' | 'fund';
    code: string; // ticker, or a fund's scheme code
    name: string;
    value: number | null;
    gain: number | null; // negative: a loss you'd book by selling
    gain_pct: number | null;
    return_pct: number; // compound a year over `years`
    peer_median: number;
    years: number;
    peers: string;
    behind: number; // points a year behind the peer median
    held_in: string[];
}

/** Rupee holdings across every portfolio that trail their peers, furthest behind first. */
export const useLaggards = () => {
    return useQuery({
        queryKey: ['laggards'],
        queryFn: async () => (await apiClient.get<{ laggards: Laggard[]; keeping_up: number; unchecked: string[] }>('/portfolio/laggards')).data,
    });
};

export interface DirectSwitch {
    code: string; // the Regular plan's scheme code
    name: string;
    value: number | null;
    gain: number | null; // switching is a sale: this gain gets taxed
    direct_code: string;
    direct_name: string;
    years: number;
    regular_return: number;
    direct_return: number;
    cost_per_year: number | null;
    held_in: string[];
}

export const useDirectSavings = () => {
    return useQuery({
        queryKey: ['direct-savings'],
        queryFn: async () => (await apiClient.get<{ switches: DirectSwitch[]; cost_per_year: number; unchecked: string[] }>('/portfolio/direct-savings')).data,
    });
};

export interface RetirementGoal {
    age: number; // a year older for each year since saved_on
    retire_age: number;
    life_age: number;
    expense: number;
    inflation: number;
    pre_return: number;
    post_return: number;
    monthly_now: number;
    saved_on?: string | null;
}

/** Your saved retirement goal (null until saved), today's value of every rupee holding across your portfolios less
 *  what other goals set aside, and that set-aside amount. */
export const useRetirementGoal = () => {
    return useQuery({
        queryKey: ['retirementGoal'],
        queryFn: async () => (await apiClient.get<{ goal: RetirementGoal | null; invested: number; set_aside?: number }>('/portfolio/retirement-goal')).data,
    });
};

/** A savings goal other than retirement: `target` in today's rupees by the date `by`. */
export interface SavingsGoal {
    kind?: GoalKind;
    name: string;
    target: number;
    by: string;
    inflation: number;
    return_pct: number;
    set_aside: number;
    monthly_now: number;
}

export const useSavingsGoals = () => useQuery({
    queryKey: ['goals'],
    queryFn: async () => (await apiClient.get<{ goals: SavingsGoal[] }>('/portfolio/goals')).data,
});

/** Save the whole list of goals; retirement's figures change with what they set aside. */
export const useSaveSavingsGoals = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (goals: SavingsGoal[]) => (await apiClient.put<{ goals: SavingsGoal[] }>('/portfolio/goals', { goals })).data,
        onSuccess: () => Promise.all([
            queryClient.invalidateQueries({ queryKey: ['goals'] }),
            queryClient.invalidateQueries({ queryKey: ['retirementGoal'] }),
        ]),
    });
};

/** Save the retirement goal, or forget it (null). */
export const useSaveRetirementGoal = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (goal: RetirementGoal | null) => {
            if (goal) await apiClient.put('/portfolio/retirement-goal', goal);
            else await apiClient.delete('/portfolio/retirement-goal');
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['retirementGoal'] }),
    });
};

export interface PlanStep {
    action: 'buy' | 'sell' | 'review';
    kind: 'stock' | 'fund';
    code: string;
    name: string;
    amount: number | null;
    where: string[]; // portfolios holding it; empty for something new
    why: string;
}

export interface ActionPlan {
    monthly: number | null; // null until given or saved with the retirement goal
    basis: string | null;
    steps: PlanStep[];
    review_count: number;
    goals: GoalStatus[]; // your other savings goals, on top of the SIP
}

export interface GoalStatus {
    kind?: GoalKind;
    name: string;
    by: string; // YYYY-MM-DD
    cost: number; // by then, after price rises
    monthly_now: number;
    monthly_needed: number | null; // null when the date has passed and it is still short
    on_track: boolean;
}

/** This month's checklist across every portfolio; `monthly` overrides the SIP saved with the retirement goal. */
export const useActionPlan = (monthly?: number) => {
    return useQuery({
        queryKey: ['portfolioBalance', 'plan', monthly ?? null],
        queryFn: async () => (await apiClient.get<ActionPlan>('/portfolio/action-plan', { params: monthly ? { monthly } : {} })).data,
        placeholderData: prev => prev,
        refetchOnWindowFocus: true,  // the Slack bot can change the SIP, mix or holdings while this tab sits open
    });
};

/** Save the target mix (null: back to the risk profile's starting point); every portfolio's check uses it. */
export const useSaveTargetMix = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (target: TargetMix | null) =>
            (target ? await apiClient.put<TargetMix>('/portfolio/target-mix', target) : await apiClient.delete<TargetMix>('/portfolio/target-mix')).data,
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['portfolioBalance'] }),
    });
};

export interface TradebookSummary {
    imported_at: string;
    trades: number;
    first_trade: string | null;
    excluded: string[]; // left out: a split or bonus the tradebook can't show
    warnings: string[];
    gaps: { ticker: string; portfolio_shares: number; tradebook_shares: number }[];
    xirr: number | null; // annual return, %
}

/** The portfolio's imported tradebook (buy dates behind its holdings); null before one is imported. */
export const useTradebook = (id: number) => {
    return useQuery({
        queryKey: ['tradebook', id],
        queryFn: async () => (await apiClient.get<TradebookSummary | null>(`/portfolio/${id}/trades`)).data,
    });
};

/** Replace (trades) or remove (null) the portfolio's tradebook; the balance check's tax figures follow it. */
export const useSaveTradebook = (id: number) => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (trades: { symbol: string; date: string; side: 'buy' | 'sell'; quantity: number; price: number }[] | null) => {
            if (trades) return (await apiClient.put<TradebookSummary>(`/portfolio/${id}/trades`, { trades })).data;
            await apiClient.delete(`/portfolio/${id}/trades`);
            return null;
        },
        onSuccess: data => {
            queryClient.setQueryData(['tradebook', id], data);
            queryClient.invalidateQueries({ queryKey: ['portfolioBalance'] });
        },
    });
};

export interface StockExposure {
    ticker: string;
    via_funds: number;
    funds: { name: string; amount: number; weight: number }[];
    holdings_as_of: string | null;
}

/** How much of one company you own through your mutual funds, across every portfolio. */
export const useStockExposure = (ticker: string) => {
    return useQuery({
        queryKey: ['stockExposure', ticker],
        queryFn: async () => (await apiClient.get<StockExposure>(`/portfolio/exposure/${encodeURIComponent(ticker)}`)).data,
    });
};

export type AssetKind = 'fd' | 'ppf' | 'epf' | 'gold' | 'cash';
export interface AssetInput { kind: AssetKind; name: string; amount: number; as_of: string; rate_pct: number | null; matures_on: string | null }
export interface OtherAsset extends AssetInput { id: number; asset_class: 'debt' | 'gold' | 'cash'; value: number; tracks_gold: boolean }

/** Savings outside the portfolios, entered by hand: FDs, PPF and EPF grow at their rate. */
export const useOtherAssets = () => useQuery({
    queryKey: ['other-assets'],
    queryFn: async () => (await apiClient.get<{ assets: OtherAsset[]; total: number; by_class: Record<string, number> }>('/assets/')).data,
});

export const useSaveAsset = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, ...body }: AssetInput & { id?: number }) =>
            (id ? await apiClient.put<OtherAsset>(`/assets/${id}`, body) : await apiClient.post<OtherAsset>('/assets/', body)).data,
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['other-assets'] }),
    });
};

export const useDeleteAsset = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: number) => apiClient.delete(`/assets/${id}`),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['other-assets'] }),
    });
};
