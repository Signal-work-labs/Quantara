import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Download, Play, Plus, RefreshCw, Save, Trash2 } from "lucide-react"
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import apiClient, { resolveTicker } from "@/lib/api"
import { cn } from "@/lib/utils"
import { exportToCsv } from "@/lib/export"
import { isIndianAsset } from "@/lib/currency"
import { useQuickTickers } from "@/hooks/useStockUniverse"
import { usePortfolios, useSavePortfolio } from "@/hooks/usePortfolios"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { Field, Input } from "@/components/ui/field"
import { Select } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Table, TBody, Td, Th, THead } from "@/components/ui/table"
import { Segmented } from "@/components/ui/tabs"
import { cleanTickerDisplay } from "@/lib/currency"

interface Holding {
    id: string
    ticker: string
    weight: number
}

const US_PRESET: Holding[] = [
    { id: "us-1", ticker: "AAPL", weight: 35 },
    { id: "us-2", ticker: "NVDA", weight: 25 },
    { id: "us-3", ticker: "TLT", weight: 20 },
    { id: "us-4", ticker: "GLD", weight: 12 },
    { id: "us-5", ticker: "BIL", weight: 8 },
]
const INDIA_PRESET: Holding[] = [
    { id: "in-1", ticker: "RELIANCE.NS", weight: 35 },
    { id: "in-2", ticker: "TCS.NS", weight: 25 },
    { id: "in-3", ticker: "HDFCBANK.NS", weight: 25 },
    { id: "in-4", ticker: "INFY.NS", weight: 15 },
]

type Scenario = "conservative" | "base" | "aggressive"

// API values stay as-is; labels describe what each mode does to the projection.
const SCENARIOS: { value: Scenario; label: string; title: string }[] = [
    { value: "conservative", label: "Stress", title: "Volatility 20% higher, returns 10% lower" },
    { value: "base", label: "Base", title: "Estimates as measured" },
    { value: "aggressive", label: "Optimistic", title: "Volatility 15% lower, returns 10% higher" },
]

interface TrajectoryPoint {
    month: number
    median: number
    upper_95: number
    lower_5: number
}

interface SimulationResult {
    expected_return: number
    expected_volatility: number
    sharpe_ratio: number
    max_drawdown: number
    portfolio_beta: number
    trajectory: TrajectoryPoint[]
    diversification_benefit_pct: number
    correlation_matrix: Record<string, Record<string, number>>
    estimated_tickers: string[]
    risk_free_pct?: number // weighted by holding: India's rates for Indian stocks, US ones for US stocks
    equity_premium_pct?: number
}

const toPayloadStocks = (holdings: Holding[]) => {
    const sum = holdings.reduce((acc, h) => acc + h.weight, 0)
    return holdings.map(h => ({ ticker: h.ticker, weight: sum > 0 ? h.weight / sum : 1 / holdings.length }))
}

const INVESTMENT_OPTIONS = [100000, 500000, 1000000, 2500000, 5000000]
const HORIZONS = [5, 10, 20, 30]

/** Correlation cell tint, same bands as Compare: red moves together, green diversifies. */
const corrClass = (c: number) =>
    c >= 0.7 ? "bg-q-risk-high/15 text-q-risk-high" : c >= 0.4 ? "bg-q-warning/15 text-q-warning" : "bg-q-risk-low/15 text-q-risk-low"

export default function Simulation() {
    const quickTickers = useQuickTickers()
    const [searchParams] = useSearchParams()
    const { data: portfolios = [] } = usePortfolios()
    const savePortfolio = useSavePortfolio()
    const [loaded, setLoaded] = useState<{ id: number; name: string } | null>(null)
    const [saveName, setSaveName] = useState<string | null>(null)
    const [saveMessage, setSaveMessage] = useState<{ text: string; ok: boolean } | null>(null)
    // ?tickers=A,B,C (from Explorer) starts an equal-weight portfolio of those tickers
    const [initialHoldings] = useState<Holding[]>(() => {
        const tickers = [...new Set((searchParams.get("tickers") ?? "").split(",").map(t => t.trim().toUpperCase()).filter(Boolean))]
        return tickers.length
            ? tickers.map(t => ({ id: `q-${t}`, ticker: t, weight: Math.round(1000 / tickers.length) / 10 }))
            : INDIA_PRESET
    })
    const [holdings, setHoldings] = useState<Holding[]>(initialHoldings)
    const [newTickerInput, setNewTickerInput] = useState("")
    // Holdings as of the last run; editing weights doesn't refetch until then
    const [runHoldings, setRunHoldings] = useState<Holding[]>(initialHoldings)
    const [horizonYears, setHorizonYears] = useState(10)
    const [scenario, setScenario] = useState<Scenario>("base")
    const [initialInvestment, setInitialInvestment] = useState(1000000)
    const [view, setView] = useState<"chart" | "correlation">("chart")

    // Load ?portfolio=<id> once its data arrives (state adjusted during render, not in an effect)
    const requested = portfolios.find(p => String(p.id) === searchParams.get("portfolio"))
    if (requested && loaded?.id !== requested.id) {
        setLoaded({ id: requested.id, name: requested.name })
        setHoldings(requested.positions.map(pos => ({
            id: `p-${requested.id}-${pos.ticker}`,
            ticker: pos.ticker,
            weight: Math.round(pos.weight * 1000) / 10,
        })))
        setInitialInvestment(requested.initial_investment)
        setRunHoldings(requested.positions.map(pos => ({
            id: `p-${requested.id}-${pos.ticker}`,
            ticker: pos.ticker,
            weight: pos.weight * 100,
        })))
    }

    const handleSavePortfolio = async (asNew: boolean) => {
        const name = asNew ? saveName?.trim() : loaded?.name
        if (!name) return
        const sum = holdings.reduce((acc, h) => acc + h.weight, 0)
        if (sum <= 0) return
        try {
            const saved = await savePortfolio.mutateAsync({
                id: asNew ? undefined : loaded?.id,
                name,
                description: null,
                initial_investment: initialInvestment,
                positions: holdings.map(h => ({ ticker: h.ticker, weight: h.weight / sum })),
            })
            setLoaded({ id: saved.id, name: saved.name })
            setSaveName(null)
            setSaveMessage({ text: asNew ? `Saved as "${saved.name}"` : `Updated "${saved.name}"`, ok: true })
        } catch {
            setSaveMessage({ text: "Could not save portfolio", ok: false })
        }
        setTimeout(() => setSaveMessage(null), 3000)
    }

    const isIndian = holdings.some(h => isIndianAsset(h.ticker))
    const currSym = isIndian ? "₹" : "$"
    const locale = isIndian ? "en-IN" : "en-US"
    const amount = (v: number) => `${currSym}${Math.round(v).toLocaleString(locale)}`
    const totalWeight = holdings.reduce((sum, h) => sum + h.weight, 0)

    const handleNormalize = () => {
        if (totalWeight <= 0) return
        setHoldings(prev => prev.map(h => ({ ...h, weight: Math.round((h.weight / totalWeight) * 1000) / 10 })))
    }

    const handleAddTicker = async (tickerToAdd?: string) => {
        const typed = (tickerToAdd || newTickerInput).trim()
        if (!typed) return
        // The listing the user means ("ITC" -> ITC.NS); unknown input is kept so the run reports it
        const sym = (await resolveTicker(typed)) ?? typed.toUpperCase()
        if (!holdings.some(h => h.ticker === sym)) setHoldings(prev => [...prev, { id: `${Date.now()}-${sym}`, ticker: sym, weight: 10 }])
        setNewTickerInput("")
    }

    const runStocks = toPayloadStocks(runHoldings)
    const { data: result = null, isFetching, isError, refetch } = useQuery<SimulationResult>({
        queryKey: ["simulate", runStocks, initialInvestment, horizonYears, scenario],
        queryFn: async () => (await apiClient.post<SimulationResult>("/portfolio/simulate", {
            stocks: runStocks,
            initial_investment: initialInvestment,
            time_horizon_months: horizonYears * 12,
            volatility_mode: scenario,
        })).data,
        enabled: runStocks.length > 0,
        placeholderData: keepPreviousData,
    })

    const runSimulation = () => {
        if (JSON.stringify(toPayloadStocks(holdings)) === JSON.stringify(runStocks)) refetch()
        else setRunHoldings(holdings)
    }
    const edited = JSON.stringify(toPayloadStocks(holdings)) !== JSON.stringify(runStocks)

    const chartData = result?.trajectory ?? []
    const end = chartData[chartData.length - 1]

    const handleExport = () => exportToCsv("quantara_portfolio_projection.csv", chartData.map(pt => ({
        year: Number((pt.month / 12).toFixed(1)),
        month: pt.month,
        median_value: Math.round(pt.median),
        upper_95_ci: Math.round(pt.upper_95),
        lower_5_ci: Math.round(pt.lower_5),
        expected_return_pct: result?.expected_return.toFixed(2) ?? "",
        volatility_pct: result?.expected_volatility.toFixed(2) ?? "",
        sharpe_ratio: result?.sharpe_ratio.toFixed(2) ?? "",
    })))

    const metrics = result ? [
        { label: "Estimated yearly return", value: `${result.expected_return.toFixed(1)}%`, note: `From each holding's beta: ${result.risk_free_pct ?? 2.5}% plus beta × ${result.equity_premium_pct ?? 5.5}%` },
        { label: "Volatility", value: `${result.expected_volatility.toFixed(1)}%`, note: "Typical yearly swing (one standard deviation)" },
        { label: "Return per unit of risk", value: result.sharpe_ratio.toFixed(2), note: `Sharpe ratio, above a ${result.risk_free_pct ?? 2.5}% risk-free rate` },
        { label: `Beta vs ${isIndian ? "Nifty 50" : "S&P 500"}`, value: result.portfolio_beta.toFixed(2), note: "1.00 moves with the market" },
        { label: "Worst fall in the past year", value: `${result.max_drawdown.toFixed(1)}%`, note: "Peak to trough, at these weights" },
        { label: "Risk cut by diversifying", value: `${(result.diversification_benefit_pct || 0).toFixed(1)}%`, note: "Lower volatility than the holdings' own swings averaged, because they don't all move together" },
    ] : []

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="A lognormal model fitted to past prices projects a range of outcomes. The middle line is the median; the band holds 9 in 10 outcomes. Not a forecast."
                title="Simulation"
                description="Project how a mix of holdings might grow, with a range of likely outcomes. Estimates from past prices, not a forecast."
                actions={<Button variant="outline" size="sm" onClick={handleExport} disabled={chartData.length === 0} ><Download aria-hidden="true" />Export CSV</Button>}
            />

            <div className="grid grid-cols-1 lg:grid-cols-[22rem_1fr] gap-6 items-start">
                <aside className="space-y-6">
                    <Panel id="sim-holdings" title="Holdings"
                        description={loaded ? <>From the portfolio <span className="text-foreground font-medium">{loaded.name}</span></> : "Weights are scaled to 100% when the simulation runs"}
                        action={
                            <span className="flex items-center gap-1">
                                <Badge variant={Math.abs(totalWeight - 100) < 0.5 ? "positive" : "warning"}>Total {totalWeight.toFixed(0)}%</Badge>
                                <Button variant="ghost" size="xs" onClick={handleNormalize}><RefreshCw aria-hidden="true" />Scale</Button>
                            </span>
                        }>
                        <div className="p-4 space-y-4">
                            <div className="flex gap-2">
                                <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setHoldings(INDIA_PRESET)}>India example</Button>
                                <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setHoldings(US_PRESET)}>US example</Button>
                            </div>
                            <ul className="space-y-3">
                                {holdings.map(item => (
                                    <li key={item.id} className="space-y-1">
                                        <div className="flex items-center justify-between text-sm">
                                            <span className="font-medium text-foreground">{cleanTickerDisplay(item.ticker)}</span>
                                            <span className="flex items-center gap-2">
                                                <span className="tabular-nums">{item.weight.toFixed(1)}%</span>
                                                <Button variant="ghost" size="icon-sm" className="size-6 hover:text-q-risk-high" aria-label={`Remove ${item.ticker}`} disabled={holdings.length <= 1}
                                                    onClick={() => setHoldings(prev => prev.filter(h => h.id !== item.id))}>
                                                    <Trash2 aria-hidden="true" />
                                                </Button>
                                            </span>
                                        </div>
                                        <Slider label={`Weight for ${item.ticker}`} min={0} max={100} value={item.weight} valueText={`${item.weight.toFixed(1)}%`}
                                            onValueChange={w => setHoldings(prev => prev.map(h => (h.id === item.id ? { ...h, weight: w } : h)))} />
                                    </li>
                                ))}
                            </ul>
                            <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void handleAddTicker() }}>
                                <Input value={newTickerInput} onChange={e => setNewTickerInput(e.target.value)} placeholder="Add a stock, e.g. ITC"
                                    aria-label="Add a stock" className="min-w-0 flex-1" />
                                <Button type="submit" size="sm" disabled={!newTickerInput.trim()}><Plus aria-hidden="true" />Add</Button>
                            </form>
                            {quickTickers.some(t => !holdings.some(h => h.ticker === t)) && (
                                <div className="flex flex-wrap gap-1.5">
                                    {quickTickers.filter(t => !holdings.some(h => h.ticker === t)).slice(0, 12).map(t => (
                                        <Button key={t} variant="outline" size="xs" onClick={() => void handleAddTicker(t)} aria-label={`Add ${t}`}>
                                            <Plus aria-hidden="true" />{cleanTickerDisplay(t)}
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </Panel>

                    <Panel id="sim-settings" info="Stress raises volatility 20% and cuts returns 10%; Optimistic lowers volatility 15% and raises returns 10%." title="Assumptions">
                        <div className="p-4 space-y-4 text-sm">
                            <div className="grid grid-cols-2 gap-3">
                                <Field label="Starting amount">
                                    <Select value={String(initialInvestment)} onValueChange={v => setInitialInvestment(Number(v))}
                                        options={(INVESTMENT_OPTIONS.includes(initialInvestment) ? INVESTMENT_OPTIONS : [...INVESTMENT_OPTIONS, initialInvestment].sort((a, b) => a - b))
                                            .map(v => ({ value: String(v), label: amount(v) }))} />
                                </Field>
                                <Field label="Years">
                                    <Select value={String(horizonYears)} onValueChange={v => setHorizonYears(Number(v))} options={HORIZONS.map(y => ({ value: String(y), label: `${y} years` }))} />
                                </Field>
                            </div>
                            <div className="space-y-1.5">
                                <span className="block text-sm font-medium text-foreground">Scenario</span>
                                <Segmented label="Scenario" value={scenario} onValueChange={setScenario} items={SCENARIOS.map(sc => ({ value: sc.value, label: sc.label }))} className="flex w-full [&>button]:flex-1" />
                                <p className="text-xs text-muted-foreground">{SCENARIOS.find(s => s.value === scenario)?.title}</p>
                            </div>
                            <Button onClick={runSimulation} loading={isFetching} className="w-full">
                                {!isFetching && <Play aria-hidden="true" />}{isFetching ? "Running…" : edited ? "Run with these holdings" : "Run again"}
                            </Button>
                        </div>
                    </Panel>

                    <Panel id="sim-save" title="Save">
                        <div className="p-4 space-y-2">
                            {saveName === null ? (
                                <div className="flex gap-2">
                                    {loaded && (
                                        <Button variant="outline" size="sm" className="flex-1" loading={savePortfolio.isPending} onClick={() => handleSavePortfolio(false)}>
                                            <Save aria-hidden="true" /> Update {loaded.name}
                                        </Button>
                                    )}
                                    <Button variant="outline" size="sm" className="flex-1" onClick={() => setSaveName(loaded ? `${loaded.name} (copy)` : "")}>
                                        <Save aria-hidden="true" /> {loaded ? "Save as new" : "Save as portfolio"}
                                    </Button>
                                </div>
                            ) : (
                                <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void handleSavePortfolio(true) }}>
                                    <Input autoFocus value={saveName} maxLength={100} onChange={e => setSaveName(e.target.value)} placeholder="Portfolio name"
                                        aria-label="Portfolio name" className="min-w-0 flex-1" />
                                    <Button type="submit" size="sm" disabled={!saveName.trim() || savePortfolio.isPending}>Save</Button>
                                    <Button type="button" size="sm" variant="ghost" onClick={() => setSaveName(null)}>Cancel</Button>
                                </form>
                            )}
                            {saveMessage && <Notice tone={saveMessage.ok ? "success" : "error"}>{saveMessage.text}</Notice>}
                        </div>
                    </Panel>
                </aside>

                <div className="space-y-6 min-w-0">
                    <Panel id="sim-projection" title={`Value over ${horizonYears} years`}
                        description={end
                            ? <>Middle outcome <span className="tabular-nums text-foreground">{amount(end.median)}</span>; 9 in 10 outcomes fall between <span className="tabular-nums">{amount(end.lower_5)}</span> and <span className="tabular-nums">{amount(end.upper_95)}</span></>
                            : "The line is the middle outcome; the band holds 9 in 10 outcomes"}
                        action={
                            <Segmented label="View" size="xs" value={view} onValueChange={setView} items={[{ value: "chart", label: "Growth" }, { value: "correlation", label: "How they move together" }]} />
                        }>
                        {result && result.estimated_tickers.length > 0 && (
                            <Notice tone="warning" role="note" className="mx-4 mt-3">
                                No price history for {result.estimated_tickers.join(", ")}, so typical figures for that kind of asset are used.
                            </Notice>
                        )}
                        {isFetching && !result ? <PanelSkeleton rows={6} /> : isError && !result ? (
                            <div className="p-4"><Notice tone="error">Couldn't run the simulation. Check the tickers and try again.</Notice></div>
                        ) : !result ? <EmptyState icon={Play} title="Add holdings and run the simulation" /> : view === "chart" ? (
                            <div className="h-80 p-4">
                                <ResponsiveContainer width="100%" height="100%">
                                    <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 10, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                                        <XAxis dataKey="month" type="number" domain={[0, "dataMax"]} stroke="hsl(var(--muted-foreground))" fontSize={12}
                                            ticks={Array.from({ length: horizonYears / 5 + 1 }, (_, i) => i * 60)} tickFormatter={v => `Year ${v / 12}`} />
                                        <YAxis stroke="hsl(var(--muted-foreground))" fontSize={12} width={70}
                                            tickFormatter={v => isIndian ? `₹${(v / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 1 })}L` : `$${(v / 1e6).toFixed(1)}M`} />
                                        <Tooltip contentStyle={{ backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", fontSize: 12 }}
                                            labelFormatter={m => `Year ${(Number(m) / 12).toFixed(1)}`}
                                            formatter={v => (Array.isArray(v) ? [`${amount(Number(v[0]))} to ${amount(Number(v[1]))}`, "9 in 10 outcomes"] : [amount(Number(v)), "Middle outcome"])} />
                                        <Area type="monotone" dataKey={(p: TrajectoryPoint) => [p.lower_5, p.upper_95]} name="range" stroke="none" fill="hsl(var(--primary))" fillOpacity={0.12} />
                                        <Area type="monotone" dataKey="median" name="median" stroke="hsl(var(--primary))" strokeWidth={2} fill="none" />
                                    </AreaChart>
                                </ResponsiveContainer>
                            </div>
                        ) : (
                            <div className="space-y-3 p-4">
                                <Table className="w-auto">
                                    <THead><tr><Th><span className="sr-only">Holding</span></Th>{runHoldings.map(h => <Th key={h.ticker} align="center">{cleanTickerDisplay(h.ticker)}</Th>)}</tr></THead>
                                    <TBody className="divide-y-0">
                                        {runHoldings.map(a => (
                                            <tr key={a.ticker}>
                                                <Td rowHeader className="text-xs font-medium text-muted-foreground">{cleanTickerDisplay(a.ticker)}</Td>
                                                {runHoldings.map(b => {
                                                    const c = result.correlation_matrix?.[a.ticker]?.[b.ticker]
                                                    return (
                                                        <Td key={b.ticker} align="center" className="p-0.5">
                                                            <span className={cn("block min-w-16 rounded-md px-3 py-2 tabular-nums", c !== undefined && a.ticker !== b.ticker ? corrClass(c) : "text-muted-foreground")}>
                                                                {c === undefined ? "—" : c.toFixed(2)}
                                                            </span>
                                                        </Td>
                                                    )
                                                })}
                                            </tr>
                                        ))}
                                    </TBody>
                                </Table>
                                <p className="text-xs text-muted-foreground">
                                    1.00 means two holdings move exactly together. Red (0.70 and up) moves together, amber is in between,
                                    green (below 0.40) helps diversify. From one year of daily returns.
                                </p>
                            </div>
                        )}
                    </Panel>

                    {result && (
                        <Panel id="sim-metrics" info="Expected return comes from each holding's beta. Sharpe ratio is return above the risk-free rate per unit of volatility. Diversifying lowers risk when holdings don't move together." title="Risk and return"
                            description={`${SCENARIOS.find(s => s.value === scenario)?.label} scenario. Figures are yearly unless stated.`}>
                            <dl className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 divide-y sm:divide-y-0 divide-border">
                                {metrics.map(m => (
                                    <div key={m.label} className="p-4 space-y-0.5">
                                        <dt className="text-xs text-muted-foreground">{m.label}</dt>
                                        <dd className="text-xl font-semibold tabular-nums text-foreground">{m.value}</dd>
                                        <dd className="text-xs text-muted-foreground">{m.note}</dd>
                                    </div>
                                ))}
                            </dl>
                        </Panel>
                    )}
                </div>
            </div>
        </div>
    )
}
