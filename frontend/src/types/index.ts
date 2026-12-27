export type Theme = "dark" | "light" | "system"

export interface ThemeProviderProps {
    children: React.ReactNode
    defaultTheme?: Theme
    storageKey?: string
}

export interface ThemeProviderState {
    theme: Theme
    setTheme: (theme: Theme) => void
}

export interface NavItem {
    name: string
    href: string
    icon: React.ComponentType<{ className?: string }>
}

export interface PortfolioStat {
    label: string
    value: string
    trend?: string
    trendStatus?: "up" | "down" | "neutral"
    subtext?: string
    isGauge?: boolean
    isBadge?: boolean
    isSparkline?: boolean
    isVol?: boolean
}

export interface Opportunity {
    ticker: string
    name: string
    risk: string
    research: number
    signal: "up" | "up-right" | "right" | "down"
    return: string
    alignment: string
}

export interface SignalEvent {
    time: string
    type: "BULLISH" | "BEARISH" | "NEUTRAL" | "VOLATILITY"
    text: string // "TCS.NS: <summary>"
    ticker?: string
    summary?: string // the signal in words, without the ticker
}

export interface User {
    id: string
    email: string
    risk_level?: string | null
    volatility_tolerance?: number | null
    investment_horizon?: number | null
    sector_preferences?: Record<string, number> | null
    is_demo?: boolean  // the shared, read-only demo account
}

export interface AuthState {
    user: User | null
    token: string | null
    isLoading: boolean
    login: (token: string, user: User) => void
    logout: () => void
    /** Swap in a fresh access token (e.g. after turning the app lock on or off). */
    setSessionToken: (token: string) => void
}
