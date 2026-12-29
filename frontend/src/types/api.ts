// Response shapes of the backend API (mirrors the FastAPI response models).

export interface StockSearchItem {
    ticker: string
    name: string
    price: string
    cap: string
    risk: number | null
    signal: string
    status: string
    change_pct: number | null
    price_updated_at: string | null
    price_stale?: boolean
    sector: string | null
    pe: number | null
    beta: number | null
    roe_pct?: number | null
    debt_to_equity?: number | null
    revenue_growth_pct?: number | null
    profit_margin_pct?: number | null
    dividend_yield_pct?: number | null
    return_1y_pct?: number | null
    /** 0-100: share of tracked NSE stocks this one beat over the past year */
    strength?: number | null
    roce_pct?: number | null
    revenue_cagr_3y_pct?: number | null
    profit_cagr_3y_pct?: number | null
    promoter_pct?: number | null
    /** Change in promoter holding from the previous quarter, in percentage points */
    promoter_change_pp?: number | null
    rsi_14?: number | null
    /** Price vs its moving average / 52-week extremes, in % */
    sma50_gap_pct?: number | null
    sma200_gap_pct?: number | null
    from_high_52w_pct?: number | null
    from_low_52w_pct?: number | null
    /** Traded value (price x volume) in the listing currency: last session, 20-session average */
    turnover_1d?: number | null
    turnover_20d?: number | null
    exchange?: string | null
    /** false: listed but nobody has opened it yet, so no price or scores */
    tracked?: boolean
    call?: "Buy" | "Hold" | "Avoid" | null
}

/** Signal metadata varies by signal type; these are the keys the UI reads. */
export interface SignalMetadata {
    ownership_change_pct?: number
    num_institutions?: number
    buy_volume?: number
    sell_volume?: number
    net_buying?: number
    num_insiders?: number
    /** Set by signals that can point either way (NSE large deals, promoter pledges) */
    direction?: "bullish" | "bearish"
    sentiment_change?: number
    [key: string]: unknown
}

export interface ApiSignal {
    id: number
    ticker: string
    signal_type: string
    strength: number
    confidence: number
    timestamp: string
    metadata: SignalMetadata
}

export interface RiskComponents {
    volatility_score: number
    beta_score: number
    leverage_score: number
    earnings_stability_score: number
    sector_risk_score: number
    valuation_risk_score: number
}

export interface StressScenario {
    id: string
    name: string
    type: string
    impact_pct: number
    status: string
    factor_breakdown: Record<string, number>
    narrative: string | null
}

export interface RiskAnalysis {
    ticker: string
    overall_risk_score: number
    risk_level: string
    risk_band: string
    components: RiskComponents
    component_weights: Record<string, number>
    explanation: string
    max_drawdown: number
    drawdown_series: { time: string; historical?: number | null; projected?: number | null; drawdown_pct?: number | null }[]
    scenarios: StressScenario[]
    factor_sensitivities: Record<string, number>
    assumed_inputs: string[]
}

export interface PeerCorrelation {
    ticker: string
    name: string
    sector: string
    correlation: number
    beta: number
    relationship: string
}

export interface StockCorrelation {
    ticker: string
    sector: string
    benchmark_ticker: string
    benchmark_correlation: number
    peers: PeerCorrelation[]
}
