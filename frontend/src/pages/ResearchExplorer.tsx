import axios from "axios"
import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { Link, useNavigate } from "react-router-dom"
import { ChevronLeft, ChevronRight, Clock, Download, Grid, List, Search, SlidersHorizontal, X } from "lucide-react"
import { cn, timeAgo } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { exportToCsv } from "@/lib/export"
import { cleanTickerDisplay, isIndianAsset, getMarketLabel } from "@/lib/currency"
import { verdictTone } from "@/lib/tone"
import PageHeader from "@/components/PageHeader"
import Panel from "@/components/Panel"
import { Checkbox } from "@/components/ui/checkbox"
import { Change } from "@/components/ui/data"
import { Dialog, DialogClose, DialogTitle, DialogTrigger, SheetContent } from "@/components/ui/dialog"
import { EmptyState, Notice, SkeletonRows } from "@/components/ui/feedback"
import { Field, Input, SearchInput } from "@/components/ui/field"
import { Select } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import { Segmented } from "@/components/ui/tabs"
import { Tip } from "@/components/ui/tooltip"
import WatchlistButton from "@/components/WatchlistButton"
import ScreenPerformance from "@/components/ScreenPerformance"
import { useFeature } from "@/hooks/useUserProfile"
import type { StockSearchItem } from "@/types/api"
import DayChange from "@/components/DayChange"
import YourSectorTag from "@/components/YourSectorTag"
import { dataCallLabel } from "@/lib/verdict"

const PAGE_SIZE = 25

/** Traded value: ₹ crore for Indian listings, $ millions otherwise. */
const traded = (value: number, ticker: string) =>
    isIndianAsset(ticker) ? `₹${(value / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr` : `$${(value / 1e6).toFixed(0)}M`

interface StockGroups { sectors: { name: string; count: number }[]; industries: { name: string; count: number }[] }

interface SavedScreen { id: number; name: string; filters: Record<string, string>; sort: string; tracking_since: string | null }

/** Fundamental screens: API parameter -> label; all percents except debt/equity (a ratio). */
const FUNDAMENTALS = [
    { key: "roe_min", label: "Min ROE %" },
    { key: "roce_min", label: "Min ROCE %" },
    { key: "debt_to_equity_max", label: "Max debt / equity" },
    { key: "revenue_growth_min", label: "Min revenue growth %" },
    { key: "revenue_cagr_3y_min", label: "Min 3Y revenue CAGR %" },
    { key: "profit_cagr_3y_min", label: "Min 3Y profit CAGR %" },
    { key: "profit_margin_min", label: "Min profit margin %" },
    { key: "dividend_yield_min", label: "Min dividend yield %" },
    { key: "return_1y_min", label: "Min 1-year return %" },
    { key: "strength_min", label: "Min strength (0–100, NSE)" },
    { key: "promoter_min", label: "Min promoter holding %" },
    { key: "promoter_change_min", label: "Min promoter change (pts)" },
    { key: "rsi_min", label: "Min RSI (14)" },
    { key: "rsi_max", label: "Max RSI (14)" },
    { key: "sma50_gap_min", label: "Min % vs 50-day avg" },
    { key: "sma200_gap_min", label: "Min % vs 200-day avg" },
    { key: "sma200_gap_max", label: "Max % vs 200-day avg" },
    { key: "from_high_min", label: "Within % of 52-wk high (e.g. -5)" },
    { key: "from_low_max", label: "Max % above 52-wk low" },
    { key: "turnover_min_cr", label: "Min avg traded value (₹ Cr/day, Indian stocks)" },
    { key: "market_cap_min_cr", label: "Min market cap (₹ Cr, Indian stocks)" },
    { key: "market_cap_max_cr", label: "Max market cap (₹ Cr, Indian stocks)" },
] as const
type FundamentalKey = (typeof FUNDAMENTALS)[number]["key"]
type Fundamentals = Partial<Record<FundamentalKey, string>>

/** Starting points that fill in the filters, so what each screen means stays visible and editable. */
const PRESETS: { label: string; filters: Fundamentals; sort: string }[] = [
    { label: "Quality compounders", filters: { roe_min: "15", debt_to_equity_max: "0.5", revenue_growth_min: "10" }, sort: "-roe" },
    { label: "Dividend payers", filters: { dividend_yield_min: "2.5", debt_to_equity_max: "1" }, sort: "-dividend_yield" },
    { label: "Momentum", filters: { return_1y_min: "20", revenue_growth_min: "5" }, sort: "-return_1y" },
    { label: "Promoters buying", filters: { promoter_change_min: "1" }, sort: "-promoter_change" },
    { label: "Oversold (RSI < 30)", filters: { rsi_max: "30", turnover_min_cr: "5" }, sort: "rsi" },
    { label: "Near 52-week high", filters: { from_high_min: "-5", sma200_gap_min: "0" }, sort: "-from_high" },
    { label: "Above 200-day average", filters: { sma200_gap_min: "0", sma50_gap_min: "0" }, sort: "-return_1y" },
    { label: "Most traded", filters: { turnover_min_cr: "100" }, sort: "-turnover" },
]

const SORTS = [
    { value: "", label: "Ticker (A–Z)" },
    { value: "-market_cap", label: "Market cap" },
    { value: "-roe", label: "ROE" },
    { value: "-roce", label: "ROCE" },
    { value: "-revenue_cagr_3y", label: "3Y revenue CAGR" },
    { value: "-profit_cagr_3y", label: "3Y profit CAGR" },
    { value: "-promoter_change", label: "Promoter change" },
    { value: "-revenue_growth", label: "Revenue growth" },
    { value: "-return_1y", label: "1-year return" },
    { value: "-strength", label: "Strength (1-year rank, NSE)" },
    { value: "-dividend_yield", label: "Dividend yield" },
    { value: "-turnover", label: "Traded value (last session)" },
    { value: "-from_high", label: "Closest to 52-week high" },
    { value: "rsi", label: "RSI (low first)" },
    { value: "pe", label: "P/E (low first)" },
    { value: "risk", label: "Risk (low first)" },
]

const pct1 = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(1)}%`)

const riskTone = (risk: number | null) =>
    risk == null ? "neutral" : risk < 33.3 ? "positive" : risk < 66.7 ? "warning" : "negative"

// Research-quality bands from the backend's to_search_item
const signalTone = (signal: string) =>
    signal === "Strong" || signal === "High" ? "positive" : signal === "Weak" ? "negative" : "neutral"

const MARKETS = [{ value: "india", label: "India" }, { value: "us", label: "US" }, { value: "all", label: "All" }] as const
const SIGNALS = [{ key: "inflow", label: "Institutions buying" }, { key: "insider", label: "Insiders buying" }, { key: "sentiment", label: "Options or sentiment spike" }]

export default function ResearchExplorer() {
    const [view, setView] = useState<"list" | "grid">("list")
    const navigate = useNavigate()

    // Filter states
    const [selectedMarket, setSelectedMarket] = useState<"all" | "us" | "india">("india") // most users research Indian stocks
    const [query, setQuery] = useState("")
    const [peLimit, setPeLimit] = useState(50)
    const [betaLimit, setBetaLimit] = useState(2.0)
    const [selectedSignals, setSelectedSignals] = useState<string[]>([])
    const [fundamentals, setFundamentals] = useState<Fundamentals>({})
    const [sort, setSort] = useState("-market_cap") // largest companies first
    const [group, setGroup] = useState("") // "industry:<name>" or "sector:<name>"
    const [formulaDraft, setFormulaDraft] = useState("")
    const [formula, setFormula] = useState("") // applied on submit, not per keystroke
    const formulaBox = useRef<HTMLInputElement>(null)
    const insertField = (name: string) => {
        const next = `${formulaDraft}${formulaDraft && !formulaDraft.endsWith(" ") ? " " : ""}${name}`
        flushSync(() => setFormulaDraft(next))  // the box holds the text before focus moves, so a key pressed straight after lands after it
        formulaBox.current?.focus()
        formulaBox.current?.setSelectionRange(next.length, next.length)
    }
    const { data: formulaFields } = useQuery({
        queryKey: ["formulaFields"],
        queryFn: async () => (await apiClient.get<Record<string, string>>("/stocks/formula-fields")).data,
        staleTime: 60 * 60 * 1000,
    })
    const { data: groups } = useQuery({
        queryKey: ["stockGroups"],
        queryFn: async () => (await apiClient.get<StockGroups>("/stocks/groups")).data,
        staleTime: 60 * 60 * 1000,
    })
    const groupOptions = [
        { value: "any", label: "Any industry or sector" },
        ...(groups?.industries ?? []).map(g => ({ value: `industry:${g.name}`, label: g.name, description: `NSE industry · ${g.count} stocks` })),
        ...(groups?.sectors ?? []).map(g => ({ value: `sector:${g.name}`, label: g.name, description: `Sector · ${g.count} stocks` })),
    ]
    const [screenName, setScreenName] = useState("")
    const [filtersOpen, setFiltersOpen] = useState(false)
    const queryClient = useQueryClient()
    const { data: savedScreens = [] } = useQuery({
        queryKey: ["screens"],
        queryFn: async () => (await apiClient.get<SavedScreen[]>("/screens/")).data,
    })
    const refreshScreens = () => queryClient.invalidateQueries({ queryKey: ["screens"] })
    const saveScreen = useMutation({
        mutationFn: () => apiClient.post("/screens/", {
            name: screenName,
            sort,
            tickers: results.filter(r => r.tracked !== false).map(r => r.ticker), // what it shows now, followed forward
            filters: {
                ...Object.fromEntries(Object.entries(fundamentals).filter(([, v]) => v)),
                _market: selectedMarket, _pe: String(peLimit), _beta: String(betaLimit), _signals: selectedSignals.join(","), _group: group, _formula: formula,
            },
        }),
        onSuccess: () => { setScreenName(""); void refreshScreens() },
    })
    // A screen in words: the AI writes a formula (checked by the server's parser), which then fills the formula box
    const canDescribe = useFeature("kosh")
    const [describeText, setDescribeText] = useState("")
    const describeScreen = useMutation({
        mutationFn: async () => (await apiClient.post<{ formula: string; sort: string | null; explanation: string }>(
            "/stocks/screen-from-text", { text: describeText.trim() })).data,
        onSuccess: r => { setFormulaDraft(r.formula); setFormula(r.formula); if (r.sort) setSort(r.sort) },
    })
    const describeError = axios.isAxiosError(describeScreen.error)
        ? String(describeScreen.error.response?.data?.detail ?? "Couldn't make a screen from that") : describeScreen.error ? "Couldn't make a screen from that" : null
    const deleteScreen = useMutation({
        mutationFn: (id: number) => apiClient.delete(`/screens/${id}`),
        onSuccess: () => { void refreshScreens() },
    })
    const loadScreen = (s: SavedScreen) => {
        const { _market, _pe, _beta, _signals, _group, _formula, ...rest } = s.filters
        setFundamentals(rest as Fundamentals)
        setSort(s.sort)
        if (_market) setSelectedMarket(_market as "all" | "us" | "india")
        if (_pe) setPeLimit(Number(_pe))
        if (_beta) setBetaLimit(Number(_beta))
        setSelectedSignals(_signals ? _signals.split(",") : [])
        setGroup(_group ?? "")
        setFormula(_formula ?? "")
        setFormulaDraft(_formula ?? "")
    }
    const activeFundamentals = Object.entries(fundamentals).filter(([, v]) => v !== undefined && v.trim() !== "" && !Number.isNaN(Number(v)))
    // Page resets whenever the filters change (derived during render, no effect needed)
    const filterKey = JSON.stringify([query, selectedMarket, peLimit, betaLimit, selectedSignals, activeFundamentals, sort, group, formula])
    const [pageState, setPageState] = useState({ key: filterKey, page: 0 })
    const page = pageState.key === filterKey ? pageState.page : 0
    const setPage = (p: number) => setPageState({ key: filterKey, page: p })
    const [selectedTickers, setSelectedTickers] = useState<string[]>([])

    // Query backend Stock Search API
    const { data, isLoading, error: searchError, refetch } = useQuery({
        queryKey: ["stocksSearch", query, selectedMarket, peLimit, betaLimit, selectedSignals, activeFundamentals, sort, group, formula, page],
        retry: (count, err) => !(axios.isAxiosError(err) && err.response?.status === 422) && count < 3,
        queryFn: async () => {
            const params: Record<string, string | number> = { limit: PAGE_SIZE, offset: page * PAGE_SIZE }
            if (query) params.query = query
            if (selectedMarket !== "all") params.market = selectedMarket
            if (peLimit < 50) params.pe_max = peLimit
            if (betaLimit < 2.0) params.beta_max = betaLimit
            if (selectedSignals.length > 0) params.signals = selectedSignals.join(",")
            for (const [k, v] of activeFundamentals) params[k] = Number(v)
            if (group) params[group.startsWith("industry:") ? "industry" : "sector"] = group.slice(group.indexOf(":") + 1)
            if (sort) params.sort = sort
            if (formula) params.formula = formula

            const res = await apiClient.get<{ stocks: StockSearchItem[]; total_count: number }>("/stocks/search", { params })
            return res.data
        }
    })

    // Mirrors the backend: these filters need fundamentals, which only tracked stocks have
    const dataFiltersOn = peLimit < 50 || betaLimit < 2.0 || selectedSignals.length > 0 || activeFundamentals.length > 0 || group !== "" || formula !== ""
    const formulaError = axios.isAxiosError(searchError) && searchError.response?.status === 422
        ? String(searchError.response.data?.detail ?? "Couldn't read the formula") : null
    const results = data?.stocks || []
    const latestPriceAt = results.map(r => r.price_updated_at).filter((t): t is string => !!t).sort().at(-1)
    const totalCount = data?.total_count || 0
    const { data: health } = useQuery({
        queryKey: ["dataHealth"],
        queryFn: async () => (await apiClient.get<{ tracked?: number; with_fundamentals?: number; stock_export_enabled?: boolean }>("/market/data-health")).data,
        staleTime: 5 * 60 * 1000,
    })
    // Newly tracked stocks have no call until their fundamentals arrive (about 600 an hour)
    const stillLoading = health?.tracked && health.with_fundamentals !== undefined ? health.tracked - health.with_fundamentals : 0

    const handleSignalToggle = (signal: string) => {
        setSelectedSignals(prev =>
            prev.includes(signal)
                ? prev.filter(s => s !== signal)
                : [...prev, signal]
        )
    }

    const handleResetAll = () => {
        setSelectedMarket("india")
        setQuery("")
        setPeLimit(50)
        setBetaLimit(2.0)
        setSelectedSignals([])
        setFundamentals({})
        setGroup("")
        setFormula("")
        setFormulaDraft("")
        setSort("-market_cap")
        setSelectedTickers([])
    }

    const handleToggleSelect = (ticker: string) => {
        setSelectedTickers(prev =>
            prev.includes(ticker)
                ? prev.filter(t => t !== ticker)
                : [...prev, ticker]
        )
    }

    const handleSelectAll = () => {
        if (selectedTickers.length === results.length && results.length > 0) {
            setSelectedTickers([])
        } else {
            setSelectedTickers(results.map((r) => r.ticker))
        }
    }

    const handleExport = (onlySelected = false) => {
        const source = onlySelected
            ? results.filter((r) => selectedTickers.includes(r.ticker))
            : results

        if (source.length === 0) return

        const exportRows = source.map((r) => ({
            ticker: r.ticker,
            name: r.name || "",
            price: r.price,
            market_cap: r.cap,
            risk_score: r.risk ?? "",
            signal: r.signal,
            call: r.call ? dataCallLabel(r.call) : "",
            sector: r.sector || "",
            pe_ratio: r.pe ?? "",
            beta: r.beta ?? "",
            roe_pct: r.roe_pct ?? "",
            debt_to_equity: r.debt_to_equity ?? "",
            revenue_growth_pct: r.revenue_growth_pct ?? "",
            profit_margin_pct: r.profit_margin_pct ?? "",
            dividend_yield_pct: r.dividend_yield_pct ?? "",
            return_1y_pct: r.return_1y_pct ?? "",
            strength: r.strength ?? "",
            roce_pct: r.roce_pct ?? "",
            revenue_cagr_3y_pct: r.revenue_cagr_3y_pct ?? "",
            profit_cagr_3y_pct: r.profit_cagr_3y_pct ?? "",
            promoter_pct: r.promoter_pct ?? "",
            promoter_change_pp: r.promoter_change_pp ?? "",
            rsi_14: r.rsi_14 ?? "",
            sma50_gap_pct: r.sma50_gap_pct ?? "",
            sma200_gap_pct: r.sma200_gap_pct ?? "",
            from_high_52w_pct: r.from_high_52w_pct ?? "",
            from_low_52w_pct: r.from_low_52w_pct ?? "",
            turnover_1d: r.turnover_1d ?? "",
            turnover_20d: r.turnover_20d ?? "",
            market: r.exchange ?? getMarketLabel(r.ticker)
        }))

        exportToCsv(
            onlySelected ? "quantara_selected_stocks.csv" : "quantara_stock_screener.csv",
            exportRows
        )
    }

    const filterCount = (group ? 1 : 0) + (formula ? 1 : 0) + activeFundamentals.length + (peLimit < 50 ? 1 : 0) + (betaLimit < 2.0 ? 1 : 0) + selectedSignals.length

    const stockLink = (ticker: string) => (
        <Link to={`/research/${ticker}`} onClick={e => e.stopPropagation()} className="font-display font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">
            {cleanTickerDisplay(ticker)}
        </Link>
    )
    const priceCell = (row: StockSearchItem) => row.price === "N/A" && row.tracked === false
        ? <span className="text-muted-foreground">Open to load</span>
        : <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap"><span className="font-medium text-foreground">{row.price}</span>{row.price_stale ? <span className="text-xs text-muted-foreground">Last verified</span> : <DayChange pct={row.change_pct} className="text-xs" />}</span>

    return (
        <div className="mx-auto max-w-[1600px] space-y-4 p-4 md:p-6">
            <PageHeader info="Each filter uses the latest figures Quantara holds for each stock. Save a screen to run it again later with the same rules." title="Find stocks" description="Screen Indian and US stocks by quality, growth, valuation, momentum and risk." />

            <div className="flex flex-wrap items-center gap-2">
                <SearchInput aria-label="Filter by name or ticker" value={query} onValueChange={setQuery} placeholder="Name or ticker…" className="w-full sm:w-64" />
                <Segmented label="Market" value={selectedMarket} onValueChange={setSelectedMarket} items={[...MARKETS]} />
                <Select aria-label="Sort by" value={sort || "ticker"} onValueChange={v => setSort(v === "ticker" ? "" : v)} className="w-48"
                    options={SORTS.map(o => ({ value: o.value || "ticker", label: o.label }))} />
                <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
                    <DialogTrigger asChild>
                        <Button variant="outline" size="sm"><SlidersHorizontal aria-hidden="true" />Filters{filterCount > 0 && <Badge variant="info" className="ml-0.5 px-1.5">{filterCount}</Badge>}</Button>
                    </DialogTrigger>
                    <SheetContent aria-describedby={undefined}>
                        <div className="border-b border-border px-5 py-4">
                            <DialogTitle className="text-base">Filters</DialogTitle>
                        </div>
                        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
                            <section className="space-y-2" aria-labelledby="f-group">
                                <h3 id="f-group" className="text-sm font-semibold text-foreground">Industry or sector</h3>
                                <Select aria-labelledby="f-group" value={group || "any"} onValueChange={v => setGroup(v === "any" ? "" : v)} options={groupOptions} />
                                <p className="text-xs text-muted-foreground">Industries are NSE's groups, the ones a stock's peers come from; sectors cover US stocks too.</p>
                            </section>
                            <section className="space-y-3" aria-labelledby="f-fund">
                                <h3 id="f-fund" className="text-sm font-semibold text-foreground">Fundamentals and technicals</h3>
                                <div className="grid grid-cols-2 gap-3">
                                    {FUNDAMENTALS.map(f => (
                                        <Field key={f.key} label={<span className="text-xs font-normal text-muted-foreground">{f.label}</span>}>
                                            <Input type="number" inputMode="decimal" step="any" placeholder="Any" className="h-8"
                                                value={fundamentals[f.key] ?? ""} onChange={e => setFundamentals(prev => ({ ...prev, [f.key]: e.target.value }))} />
                                        </Field>
                                    ))}
                                </div>
                                <p className="text-xs text-muted-foreground">Covers the Nifty 500 and any stock you've opened. For NSE stocks, P/E, margins, ROE, debt/equity, ROCE, 3-year growth and dividend yield come from the company's own NSE filings (Yahoo where a filing can't give one); other ratios and returns from Yahoo, daily; promoter holding from NSE filings, quarterly; RSI, moving averages, 52-week range and traded value from daily closes. Blank means no data, and that stock is left out of a filter.</p>
                            </section>
                            <section className="space-y-4" aria-labelledby="f-limits">
                                <h3 id="f-limits" className="text-sm font-semibold text-foreground">Valuation and risk</h3>
                                <div className="space-y-2">
                                    <div className="flex justify-between text-xs"><span className="text-muted-foreground">Max P/E</span><span className="font-medium tabular-nums">{peLimit === 50 ? "Any" : `${peLimit}x`}</span></div>
                                    <Slider label="Max P/E" value={peLimit} onValueChange={setPeLimit} min={5} max={50} valueText={peLimit === 50 ? "Any" : `${peLimit} times earnings`} />
                                </div>
                                <div className="space-y-2">
                                    <div className="flex justify-between text-xs"><span className="text-muted-foreground">Max beta</span><span className="font-medium tabular-nums">{betaLimit === 2.0 ? "Any" : betaLimit.toFixed(2)}</span></div>
                                    <Slider label="Max beta" value={betaLimit} onValueChange={setBetaLimit} min={0.5} max={2.0} step={0.05} valueText={betaLimit === 2.0 ? "Any" : betaLimit.toFixed(2)} />
                                </div>
                            </section>
                            <section className="space-y-2" aria-labelledby="f-signals">
                                <h3 id="f-signals" className="text-sm font-semibold text-foreground">Signals</h3>
                                {SIGNALS.map(sig => <Checkbox key={sig.key} label={sig.label} checked={selectedSignals.includes(sig.key)} onCheckedChange={() => handleSignalToggle(sig.key)} />)}
                            </section>
                            {canDescribe && (
                                <section className="space-y-2" aria-labelledby="f-describe">
                                    <h3 id="f-describe" className="text-sm font-semibold text-foreground">Describe a screen</h3>
                                    <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (describeText.trim().length >= 3) describeScreen.mutate() }}>
                                        <Input aria-labelledby="f-describe" value={describeText} maxLength={300} onChange={e => setDescribeText(e.target.value)}
                                            placeholder="Profitable mid caps with little debt, best ROE first" className="h-8 text-xs" />
                                        <Button type="submit" size="sm" variant="outline" disabled={describeScreen.isPending}>{describeScreen.isPending ? "Working…" : "Make"}</Button>
                                    </form>
                                    {describeError && <Notice tone="error">{describeError}</Notice>}
                                    {describeScreen.data && !describeError && (
                                        <p className="text-xs text-muted-foreground" role="status">{describeScreen.data.explanation || "Screen made."} The formula is below: edit it if it's not quite right.</p>
                                    )}
                                </section>
                            )}
                            <section className="space-y-2" aria-labelledby="f-formula">
                                <h3 id="f-formula" className="text-sm font-semibold text-foreground">Advanced: formula</h3>
                                <form className="flex gap-2" onSubmit={e => { e.preventDefault(); setFormula(formulaDraft.trim()) }}>
                                    <Input ref={formulaBox} aria-labelledby="f-formula" aria-describedby="f-formula-help" value={formulaDraft} maxLength={300} spellCheck={false}
                                        onChange={e => setFormulaDraft(e.target.value)} placeholder="roe > 15 and pe < 25 and roce > roe" className="h-8 font-mono text-xs" />
                                    <Button type="submit" size="sm" variant="outline">Apply</Button>
                                </form>
                                {formulaError && <Notice tone="error">{formulaError}</Notice>}
                                <p id="f-formula-help" className="text-xs text-muted-foreground">
                                    Combine fields with + − × ÷ (as + - * /), compare with &gt; &lt; =, join with and, or, not, and group with brackets. Works alongside the filters below.
                                </p>
                                {formulaFields && (
                                    <details className="text-xs text-muted-foreground">
                                        <summary className="cursor-pointer text-foreground">Fields you can use</summary>
                                        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                                            {Object.entries(formulaFields).map(([k, v]) => (
                                                <div key={k} className="contents">
                                                    <dt><button type="button" className="font-mono text-foreground hover:underline" onClick={() => insertField(k)}>{k}</button></dt>
                                                    <dd>{v}</dd>
                                                </div>
                                            ))}
                                        </dl>
                                    </details>
                                )}
                            </section>
                            <section className="space-y-2" aria-labelledby="f-save">
                                <h3 id="f-save" className="text-sm font-semibold text-foreground">Save this screen</h3>
                                <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (screenName.trim()) saveScreen.mutate() }}>
                                    <Input aria-label="Name for this screen" value={screenName} maxLength={60} onChange={e => setScreenName(e.target.value)} required placeholder="Name…" className="h-8" />
                                    <Button type="submit" size="sm" variant="outline" loading={saveScreen.isPending}>Save</Button>
                                </form>
                                {saveScreen.isError && <Notice tone="error">Couldn't save this screen.</Notice>}
                            </section>
                        </div>
                        <div className="flex justify-between gap-2 border-t border-border px-5 py-3">
                            <Button variant="ghost" size="sm" onClick={handleResetAll}>Reset all</Button>
                            <DialogClose asChild><Button size="sm">Show {totalCount.toLocaleString("en-IN")} stocks</Button></DialogClose>
                        </div>
                    </SheetContent>
                </Dialog>
                <div className="ml-auto flex items-center gap-2">
                    <Segmented label="View" value={view} onValueChange={setView}
                        items={[{ value: "list", label: <><List className="size-4" aria-hidden="true" /><span className="sr-only">Table</span></> }, { value: "grid", label: <><Grid className="size-4" aria-hidden="true" /><span className="sr-only">Cards</span></> }]} />
                    <Button variant="outline" size="sm" onClick={() => handleExport(false)} disabled={results.length === 0}><Download aria-hidden="true" />Export</Button>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-muted-foreground">Quick screens</span>
                <div role="group" aria-label="Preset screens" className="contents">
                    {PRESETS.map(p => <Button key={p.label} variant="outline" size="xs" onClick={() => { setFundamentals(p.filters); setSort(p.sort) }}>{p.label}</Button>)}
                </div>
                {savedScreens.length > 0 && (
                    <div role="group" aria-label="Saved screens" className="contents">
                        {savedScreens.map(s => (
                            <span key={s.id} className="inline-flex items-center rounded-md border border-primary/40 bg-primary/5">
                                <Button variant="ghost" size="xs" className="text-primary" onClick={() => loadScreen(s)}>{s.name}</Button>
                                {s.tracking_since && <ScreenPerformance id={s.id} name={s.name} since={s.tracking_since} />}
                                <Button variant="ghost" size="icon-sm" className="size-6" aria-label={`Delete ${s.name}`} onClick={() => deleteScreen.mutate(s.id)}><X aria-hidden="true" /></Button>
                            </span>
                        ))}
                    </div>
                )}
            </div>

            <div className="grid grid-cols-1 items-start gap-6">
            <div className="min-w-0 space-y-4">
            {dataFiltersOn && (
                <Notice tone="info">
                    These filters cover tracked stocks: every NSE share plus any other stock you've opened. Clear them to browse
                    every {selectedMarket === "india" ? "Indian " : selectedMarket === "us" ? "US " : ""}listing.
                </Notice>
            )}

            {selectedTickers.length > 0 && (
                <div role="region" aria-label="Selected stocks" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2.5 text-sm">
                    <span className="flex items-center gap-2">
                        <span className="font-medium text-foreground">{selectedTickers.length} selected</span>
                        <Button variant="link" size="xs" onClick={() => setSelectedTickers([])}>Clear</Button>
                    </span>
                    <span className="flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" onClick={() => handleExport(true)}><Download aria-hidden="true" />Export {selectedTickers.length}</Button>
                        <Tip label="Select 2 to 4 stocks to compare side by side">
                            <span><Button variant="outline" size="sm" disabled={selectedTickers.length < 2 || selectedTickers.length > 4}
                                onClick={() => navigate(`/compare?tickers=${selectedTickers.join(",")}`)}>Compare</Button></span>
                        </Tip>
                        <Button size="sm" onClick={() => navigate(`/simulation?tickers=${selectedTickers.join(",")}`)}>Simulate</Button>
                    </span>
                </div>
            )}

            <Panel id="screener-results" info="Ratings come from the latest figures Quantara holds. Open a stock for its full verdict and risk breakdown." title={isLoading ? "Stocks" : `${totalCount.toLocaleString("en-IN")} stocks`}
                description={health?.stock_export_enabled ? "Indian fundamental filters use dated data from the configured stock feed. Missing or stale values are left out." : stillLoading > 25 ? `Data still loading for ${stillLoading.toLocaleString("en-IN")} newly tracked stocks; their calls arrive over the next few hours.` : undefined}>
                {formulaError ? <Notice tone="error">The formula didn't run: {formulaError}</Notice>
                    : searchError ? <Notice tone="error" onRetry={() => void refetch()}>Couldn't load stocks right now.</Notice>
                    : isLoading && results.length === 0 ? <SkeletonRows rows={8} />
                    : results.length === 0 ? (
                        <EmptyState icon={Search} title="No stocks match" action={<Button variant="outline" size="sm" onClick={handleResetAll}>Reset filters</Button>}>
                            Loosen a filter or clear the search.
                        </EmptyState>
                    ) : view === "grid" ? (
                        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                            {results.map(row => (
                                <article key={row.ticker} aria-label={cleanTickerDisplay(row.ticker)}
                                    className={cn("flex flex-col gap-3 rounded-lg border bg-card p-4 transition-colors hover:border-primary/50", selectedTickers.includes(row.ticker) ? "border-primary bg-primary/5" : "border-border")}>
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5">
                                                <Checkbox aria-label={`Select ${cleanTickerDisplay(row.ticker)}`} checked={selectedTickers.includes(row.ticker)} onCheckedChange={() => handleToggleSelect(row.ticker)} />
                                                {stockLink(row.ticker)}
                                                <Badge>{row.exchange ?? getMarketLabel(row.ticker)}</Badge>
                                                <WatchlistButton ticker={row.ticker} />
                                            </div>
                                            <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.name || row.sector || "—"}</p>
                                        </div>
                                        <Badge variant={riskTone(row.risk)}>Risk {row.risk == null ? "—" : Math.round(row.risk)}</Badge>
                                    </div>
                                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-y border-border/60 py-2.5 text-xs">
                                        <div><dt className="text-muted-foreground">Price</dt><dd className="mt-0.5">{priceCell(row)}</dd></div>
                                        <div className="text-right"><dt className="text-muted-foreground">Market cap</dt><dd className="mt-0.5 font-medium tabular-nums">{row.cap}</dd></div>
                                        <div><dt className="text-muted-foreground">Verdict</dt><dd className="mt-0.5">{row.call ? <Badge variant={verdictTone(row.call)}>{dataCallLabel(row.call)}</Badge> : "—"}</dd></div>
                                        <div className="text-right"><dt className="text-muted-foreground">Sector</dt><dd className="mt-0.5 truncate">{row.sector ?? "—"}<YourSectorTag sector={row.sector} /></dd></div>
                                    </dl>
                                    <div className="flex gap-2">
                                        <Button asChild variant="outline" size="xs" className="flex-1"><Link to={`/research/${row.ticker}`}>Research</Link></Button>
                                        <Button asChild variant="outline" size="xs" className="flex-1"><Link to={`/risk/${row.ticker}`}>Risk</Link></Button>
                                    </div>
                                </article>
                            ))}
                        </div>
                    ) : (
                        <Table label="Screener results">
                            <THead><tr>
                                <Th sticky className="w-[260px] min-w-[220px]">
                                    <span className="flex items-center gap-3">
                                        <Checkbox aria-label="Select all on this page" checked={results.length > 0 && selectedTickers.length === results.length} onCheckedChange={handleSelectAll} />Stock
                                    </span>
                                </Th>
                                <Th numeric>Price</Th><Th numeric><Term name="marketCap" /></Th>
                                <Th><Tip label="Buy, Hold or Weak numbers, from the stock's numbers; open the stock for the full call"><span className="underline decoration-dotted underline-offset-4">Verdict</span></Tip></Th>
                                <Th numeric><Term name="roe" /></Th><Th numeric><Term name="roce" /></Th>
                                <Th numeric><Tip label="Change in promoter holding from the previous quarter"><span className="underline decoration-dotted underline-offset-4">Promoter Δ</span></Tip></Th>
                                <Th numeric>1Y return</Th>
                                <Th numeric><Term name="strength" /></Th>
                                <Th numeric><Term name="rsi" /></Th>
                                <Th numeric>From 52w high</Th>
                                <Th numeric><Tip label="Traded value in the last session"><span className="underline decoration-dotted underline-offset-4">Traded</span></Tip></Th>
                                <Th>Risk</Th><Th>Research</Th><Th>Sector</Th>
                            </tr></THead>
                            <TBody>
                                {results.map(row => (
                                    <Tr key={row.ticker} onClick={() => navigate(`/research/${row.ticker}`)}
                                        className={cn("cursor-pointer", selectedTickers.includes(row.ticker) && "bg-primary/5")}>
                                        <Td sticky>
                                            <div className="flex items-center gap-3">
                                                <span onClick={e => e.stopPropagation()}>
                                                    <Checkbox aria-label={`Select ${cleanTickerDisplay(row.ticker)}`} checked={selectedTickers.includes(row.ticker)} onCheckedChange={() => handleToggleSelect(row.ticker)} />
                                                </span>
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-1.5" onClick={e => e.stopPropagation()}>
                                                        {stockLink(row.ticker)}
                                                        <WatchlistButton ticker={row.ticker} />
                                                    </div>
                                                    <div className="max-w-[220px] truncate text-xs text-muted-foreground">{row.exchange ?? getMarketLabel(row.ticker)} · {row.name}</div>
                                                </div>
                                            </div>
                                        </Td>
                                        <Td numeric>{priceCell(row)}</Td>
                                        <Td numeric className="text-muted-foreground">{row.cap}</Td>
                                        <Td>{row.call ? <Badge variant={verdictTone(row.call)}>{dataCallLabel(row.call)}</Badge> : "—"}</Td>
                                        <Td numeric className="text-muted-foreground">{pct1(row.roe_pct)}</Td>
                                        <Td numeric className="text-muted-foreground">{pct1(row.roce_pct)}</Td>
                                        <Td numeric>{row.promoter_change_pp == null ? "—" : <span className={row.promoter_change_pp > 0 ? "text-q-risk-low" : row.promoter_change_pp < 0 ? "text-q-risk-high" : ""}>{row.promoter_change_pp > 0 ? "+" : ""}{row.promoter_change_pp.toFixed(2)} pts</span>}</Td>
                                        <Td numeric>{row.return_1y_pct == null ? "—" : <Change value={row.return_1y_pct} />}</Td>
                                        <Td numeric className="text-muted-foreground">{row.strength ?? "—"}</Td>
                                        <Td numeric className={row.rsi_14 == null ? "text-muted-foreground" : row.rsi_14 >= 70 ? "text-q-risk-high" : row.rsi_14 <= 30 ? "text-q-risk-low" : "text-muted-foreground"}>{row.rsi_14 == null ? "—" : Math.round(row.rsi_14)}</Td>
                                        <Td numeric className="text-muted-foreground">{pct1(row.from_high_52w_pct)}</Td>
                                        <Td numeric className="whitespace-nowrap text-muted-foreground">{row.turnover_1d == null ? "—" : traded(row.turnover_1d, row.ticker)}</Td>
                                        <Td><Badge variant={riskTone(row.risk)}>{row.risk == null ? "—" : Math.round(row.risk)}</Badge></Td>
                                        <Td>{row.tracked === false ? "—" : <Badge variant={signalTone(row.signal)}>{row.signal}</Badge>}</Td>
                                        <Td className="whitespace-nowrap text-muted-foreground">{row.sector ?? "—"}<YourSectorTag sector={row.sector} /></Td>
                                    </Tr>
                                ))}
                            </TBody>
                        </Table>
                    )}
                {totalCount > PAGE_SIZE && (
                    <nav aria-label="Results pages" className="flex items-center justify-between border-t border-border px-4 py-3 text-xs tabular-nums">
                        <span className="text-muted-foreground">{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, totalCount)} of {totalCount.toLocaleString("en-IN")}</span>
                        <span className="flex gap-2">
                            <Button variant="outline" size="sm" onClick={() => setPage(page - 1)} disabled={page === 0}><ChevronLeft aria-hidden="true" />Prev</Button>
                            <Button variant="outline" size="sm" onClick={() => setPage(page + 1)} disabled={(page + 1) * PAGE_SIZE >= totalCount}>Next<ChevronRight aria-hidden="true" /></Button>
                        </span>
                    </nav>
                )}
            </Panel>
            </div>
            </div>

            <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5"><Clock className="size-3" aria-hidden="true" />Prices updated {latestPriceAt ? timeAgo(latestPriceAt) : "—"}</span>
                <span>Research insights only. Not investment advice.</span>
            </p>
        </div>
    )
}
