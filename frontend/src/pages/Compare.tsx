import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { useQueries, useQuery } from "@tanstack/react-query"
import { GitCompare, Plus, X } from "lucide-react"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { Input } from "@/components/ui/field"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import WatchlistButton from "@/components/WatchlistButton"
import { useQuickTickers } from "@/hooks/useStockUniverse"
import { cn } from "@/lib/utils"
import apiClient, { resolveTicker } from "@/lib/api"
import type { RiskAnalysis } from "@/types/api"
import { cleanTickerDisplay } from "@/lib/currency"

const MAX_TICKERS = 4

interface SimulationSnapshot {
    asset_volatilities: Record<string, number>
    correlation_matrix: Record<string, Record<string, number>>
    estimated_tickers: string[]
}

const fmt = (v: number | undefined, digits = 1, suffix = "") => (v === undefined ? "—" : `${v.toFixed(digits)}${suffix}`)
const pct = (fraction: number | undefined) => fmt(fraction === undefined ? undefined : fraction * 100, 1, "%")

/** Correlation cell tint: red for strong co-movement, green for diversifying. */
const corrClass = (c: number) =>
    c >= 0.7 ? "bg-q-risk-high/15 text-q-risk-high" : c >= 0.4 ? "bg-q-warning/15 text-q-warning" : "bg-q-risk-low/15 text-q-risk-low"

export default function Compare() {
    const [searchParams, setSearchParams] = useSearchParams()
    const tickers = [...new Set((searchParams.get("tickers") ?? "").split(",").map(t => t.trim().toUpperCase()).filter(Boolean))].slice(0, MAX_TICKERS)
    const [input, setInput] = useState("")
    const quickTickers = useQuickTickers()

    const setTickers = (next: string[]) => setSearchParams(next.length ? { tickers: next.join(",") } : {})
    const addTicker = async (t: string) => {
        if (!t.trim()) return
        const sym = (await resolveTicker(t)) ?? t.trim().toUpperCase() // "ITC" -> ITC.NS
        if (!tickers.includes(sym) && tickers.length < MAX_TICKERS) setTickers([...tickers, sym])
        setInput("")
    }

    const risks = useQueries({
        queries: tickers.map(t => ({
            queryKey: ["stockRisk", t],
            queryFn: async () => (await apiClient.get<RiskAnalysis>(`/stocks/${t}/risk`)).data,
        })),
    })

    // Equal-weight simulation gives real pairwise correlations and volatilities from price history
    const { data: sim, isLoading: loadingSim } = useQuery({
        queryKey: ["compareSim", tickers],
        queryFn: async () =>
            (await apiClient.post<SimulationSnapshot>("/portfolio/simulate", {
                stocks: tickers.map(t => ({ ticker: t, weight: 1 / tickers.length })),
                initial_investment: 100000,
                time_horizon_months: 12,
            })).data,
        enabled: tickers.length >= 2,
    })

    const rows: { label: string; value: (i: number, t: string) => string; text?: boolean }[] = [
        { label: "Risk score", value: i => fmt(risks[i].data?.overall_risk_score) },
        { label: "Risk level", value: i => risks[i].data?.risk_level ?? "—", text: true },
        { label: "Beta (1.00 moves with the market)", value: i => fmt(risks[i].data?.factor_sensitivities?.market_beta, 2) },
        { label: "Yearly volatility", value: (_, t) => pct(sim?.asset_volatilities?.[t]) },
        { label: "Worst fall in the past year", value: i => pct(risks[i].data?.max_drawdown) },
        { label: "Volatility score", value: i => fmt(risks[i].data?.components?.volatility_score) },
        { label: "Debt score", value: i => fmt(risks[i].data?.components?.leverage_score) },
        { label: "Valuation score", value: i => fmt(risks[i].data?.components?.valuation_risk_score) },
        { label: "Earnings instability score", value: i => fmt(risks[i].data?.components?.earnings_stability_score) },
        {
            label: "Worst modelled shock",
            value: i => {
                const sc = risks[i].data?.scenarios ?? []
                return sc.length ? `${Math.min(...sc.map(s => s.impact_pct)).toFixed(1)}%` : "—"
            },
        },
    ]

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Uses the same risk engine as Risk breakdown: one year of prices plus the latest financials for each stock." title="Compare" description={`Risk side by side for up to ${MAX_TICKERS} stocks, and how closely they move together.`} />

            <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                    {tickers.map(t => (
                        <span key={t} className="inline-flex h-9 items-center gap-1 rounded-md border border-border bg-card pl-3 pr-1 text-sm font-medium">
                            {cleanTickerDisplay(t)}
                            <Button variant="ghost" size="icon-sm" className="size-7" aria-label={`Remove ${t}`} onClick={() => setTickers(tickers.filter(x => x !== t))}><X aria-hidden="true" /></Button>
                        </span>
                    ))}
                    {tickers.length < MAX_TICKERS && (
                        <form onSubmit={e => { e.preventDefault(); void addTicker(input) }} className="flex gap-2">
                            <Input value={input} onChange={e => setInput(e.target.value)} placeholder="Add a stock, e.g. ITC" aria-label="Add ticker" className="w-48" />
                            <Button type="submit" size="sm" aria-label="Add"><Plus aria-hidden="true" />Add</Button>
                        </form>
                    )}
                </div>
                {tickers.length < MAX_TICKERS && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="mr-1 text-xs font-medium text-muted-foreground">Popular</span>
                        {quickTickers.filter(t => !tickers.includes(t)).slice(0, 16).map(t => (
                            <Button key={t} variant="outline" size="xs" onClick={() => void addTicker(t)} aria-label={`Add ${t}`}>
                                <Plus aria-hidden="true" />{cleanTickerDisplay(t)}
                            </Button>
                        ))}
                    </div>
                )}
            </div>

            {tickers.length < 2 ? (
                <Panel id="compare-empty" title="Pick stocks">
                    <EmptyState icon={GitCompare} title="Pick at least two stocks">Add up to {MAX_TICKERS} to see their risk side by side and how closely they move together.</EmptyState>
                </Panel>
            ) : (
                <>
                    <Panel id="compare-risk" info="The same six factors and weights as Risk breakdown: volatility, leverage and valuation 20% each, beta and earnings stability 15%, sector 10%." title="Risk side by side" description="Scores run 0 (lowest risk) to 100 (highest)">
                        <Table>
                            <THead><tr>
                                <Th sticky>Measure</Th>
                                {tickers.map((t, i) => (
                                    <Th key={t} numeric>
                                        <span className="inline-flex items-center gap-1">
                                            <Link to={`/research/${t}`} className="text-foreground hover:text-primary">{cleanTickerDisplay(t)}</Link>
                                            <WatchlistButton ticker={t} />
                                        </span>
                                        {risks[i].isLoading && <span className="block text-xs font-normal">Loading…</span>}
                                        {risks[i].isError && <span className="block text-xs font-normal text-q-risk-high">Couldn't load</span>}
                                    </Th>
                                ))}
                            </tr></THead>
                            <TBody>
                                {rows.map(row => (
                                    <Tr key={row.label}>
                                        <Td sticky rowHeader className="text-muted-foreground">{row.label}</Td>
                                        {tickers.map((t, i) => <Td key={t} numeric={!row.text} align={row.text ? "right" : undefined} className="text-foreground">{row.value(i, t)}</Td>)}
                                    </Tr>
                                ))}
                            </TBody>
                        </Table>
                    </Panel>

                    <Panel id="compare-corr" info="Correlation of daily returns over the past year. Stocks that move together give less protection when one falls." title="How they move together"
                        description="1.00 means they move exactly together. Red (0.70 and up) moves together, amber is in between, green (below 0.40) helps diversify. From one year of daily returns.">
                        {loadingSim ? <PanelSkeleton rows={tickers.length} /> : !sim ? <div className="p-4"><Notice tone="error">Couldn't work out how they move together.</Notice></div> : (
                            <div className="space-y-3 p-4">
                                <Table className="w-auto">
                                    <THead><tr><Th><span className="sr-only">Stock</span></Th>{tickers.map(t => <Th key={t} align="center">{cleanTickerDisplay(t)}</Th>)}</tr></THead>
                                    <TBody className="divide-y-0">
                                        {tickers.map(a => (
                                            <tr key={a}>
                                                <Td rowHeader className="text-xs font-medium text-muted-foreground">{cleanTickerDisplay(a)}</Td>
                                                {tickers.map(b => {
                                                    const c = sim.correlation_matrix?.[a]?.[b]
                                                    return (
                                                        <Td key={b} align="center" className="p-0.5">
                                                            <span className={cn("block min-w-16 rounded-md px-3 py-2 tabular-nums", c !== undefined && a !== b ? corrClass(c) : "text-muted-foreground")}>
                                                                {c === undefined ? "—" : c.toFixed(2)}
                                                            </span>
                                                        </Td>
                                                    )
                                                })}
                                            </tr>
                                        ))}
                                    </TBody>
                                </Table>
                                {sim.estimated_tickers?.length > 0 && (
                                    <Notice tone="info">No price history for {sim.estimated_tickers.join(", ")}, so their figures are typical values for that kind of asset.</Notice>
                                )}
                            </div>
                        )}
                    </Panel>
                </>
            )}
        </div>
    )
}
