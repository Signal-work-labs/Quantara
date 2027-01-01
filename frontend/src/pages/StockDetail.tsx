import { useEffect, useRef, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { cn, timeAgo } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { cleanTickerDisplay, getMarketLabel, isIndianAsset } from "@/lib/currency"
import type { RiskAnalysis, StockSearchItem } from "@/types/api"
import DayChange from "@/components/DayChange"
import WatchlistButton from "@/components/WatchlistButton"
import VerdictCard, { VerdictBadge } from "@/components/VerdictCard"
import PriceChart from "@/components/PriceChart"
import ValuationChart from "@/components/ValuationChart"
import ResultsChart from "@/components/ResultsChart"
import BalanceSheet from "@/components/stock/BalanceSheet"
import StockCommentary from "@/components/StockCommentary"
import PeerTable from "@/components/PeerTable"
import SegmentHistory from "@/components/SegmentHistory"
import PriceAlertForm from "@/components/PriceAlertForm"
import TechnicalsCard from "@/components/TechnicalsCard"
import ShareholdingCard from "@/components/ShareholdingCard"
import FilingCard from "@/components/FilingCard"
import Panel from "@/components/Panel"
import { Notice } from "@/components/ui/feedback"
import KeyNumbers from "@/components/stock/KeyNumbers"
import YourPosition from "@/components/stock/YourPosition"
import ResearchReport from "@/components/stock/ResearchReport"
import { useResearch } from "@/hooks/useResearch"
import { quotePrice, quoteTime, useLiveQuote } from "@/hooks/useLiveQuote"
import StockBadge from "@/components/ui/StockBadge"

/** One stock: what it is and costs, the call, how risky it is, how it has moved, and the research behind it. */
// The page is long: these jump to each part (the ids are on wrappers here, not inside the cards)
const SECTIONS = [["s-verdict", "Verdict"], ["s-charts", "Charts"], ["s-peers", "Against peers"],
    ["s-holders", "Technicals & holders"], ["s-research", "Research & filings"]] as const
const SECTION_IDS = SECTIONS.map(([id]) => id)

/** The section being read, for the sticky links: the first one showing below them. A tapped link stays marked until
 *  the reader scrolls themselves, since the last section can't always reach the top. `ready` re-finds the sections
 *  once the page has loaded. */
function useSectionInView(ready: unknown): [string, (id: string) => void] {
    const [inView, setInView] = useState<string>(SECTION_IDS[0])
    const picked = useRef(false)
    useEffect(() => {
        const nav = document.querySelector<HTMLElement>("nav[aria-label='Sections of this page']")
        // where the sticky links end once stuck: the scrolling area's top (below the app header on phones) plus their height
        const below = Math.round((nav?.closest("main")?.getBoundingClientRect().top ?? 0) + (nav?.offsetHeight ?? 44)) + 8
        const showing = new Set<string>()
        const io = new IntersectionObserver(entries => {
            for (const e of entries) {
                if (e.isIntersecting) showing.add(e.target.id)
                else showing.delete(e.target.id)
            }
            const first = SECTION_IDS.find(id => showing.has(id))
            if (first && !picked.current) setInView(first)
        }, { rootMargin: `-${below}px 0px -55% 0px` })  // below the sticky links, in the top part of the screen
        for (const id of SECTION_IDS) {
            const el = document.getElementById(id)
            if (el) io.observe(el)
        }
        const release = () => { picked.current = false }
        const opts = { capture: true, passive: true }
        for (const ev of ["wheel", "touchstart", "keydown"] as const) window.addEventListener(ev, release, opts)
        return () => {
            io.disconnect()
            for (const ev of ["wheel", "touchstart", "keydown"] as const) window.removeEventListener(ev, release, opts)
        }
    }, [ready])
    const pick = (id: string) => { picked.current = true; setInView(id) }
    return [inView, pick]
}

export default function StockDetail() {
    const ticker = (useParams().ticker || "").toUpperCase()
    const { data: report } = useResearch(ticker)
    const { data: quote, open } = useLiveQuote(ticker)

    const { data: stock, isLoading, isError: stockError, refetch: refetchStock } = useQuery({
        queryKey: ["stockMetadata", ticker],
        queryFn: async () => {
            // track: opening a listed-but-untracked stock starts its price and risk jobs
            const res = await apiClient.get<{ stocks: StockSearchItem[] }>("/stocks/search", { params: { query: ticker, track: true } })
            return res.data.stocks?.find(s => s.ticker.toUpperCase() === ticker) ?? null
        },
        enabled: !!ticker,
    })
    const [inView, pickSection] = useSectionInView(isLoading)
    const { data: risk } = useQuery({
        queryKey: ["stockRisk", ticker],
        queryFn: async () => (await apiClient.get<RiskAnalysis>(`/stocks/${ticker}/risk`)).data,
        enabled: !!ticker,
    })

    if (!ticker) {
        return (
            <div className="p-6">
                <p className="text-sm text-muted-foreground">Search for a stock with the bar at the top, or browse <Link to="/explorer" className="text-primary hover:underline">Find stocks</Link>.</p>
            </div>
        )
    }

    // Without price history the live analysis runs on defaults; prefer the stored score then
    const riskIsGuess = risk?.assumed_inputs?.includes("price_history")
    const riskScore = (riskIsGuess ? undefined : risk?.overall_risk_score) ?? stock?.risk ?? null

    const priceAsOf = quote?.as_of ? `${getMarketLabel(ticker)} · price as of ${quoteTime(quote.as_of)}${quote.live ? "" : " (no fresh quote right now)"}`
        : stock?.price_updated_at ? `Price from ${timeAgo(stock.price_updated_at)}` : null

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
                    <Link to="/explorer" className="font-bold text-muted-foreground hover:text-foreground">Find stocks</Link>
                    <span className="text-muted-foreground" aria-hidden="true">/</span>
                    <span className="truncate font-mono text-xs text-muted-foreground" aria-current="page">
                        {isIndianAsset(ticker) ? getMarketLabel(ticker) : "US"}: {cleanTickerDisplay(ticker)}
                    </span>
                </nav>
                <div className="flex flex-wrap gap-2">
                    <Button asChild variant="outline" size="sm"><Link to={`/journal?new=1&ticker=${encodeURIComponent(ticker)}`}>Record research</Link></Button>
                    <Button asChild variant="outline" size="sm"><Link to={`/compare?tickers=${encodeURIComponent(ticker)}`}>Compare</Link></Button>
                    <Button asChild variant="outline" size="sm"><Link to={`/risk/${ticker}`}>Risk breakdown</Link></Button>
                </div>
            </div>

            {stockError && <Notice tone="error" onRetry={() => void refetchStock()}>Couldn't load stock details.</Notice>}

            <header className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-border bg-card p-4 md:p-5">
                <div className="flex min-w-0 items-start gap-4">
                <StockBadge ticker={ticker} name={stock?.name} size="lg" className="mt-0.5 hidden sm:inline-flex" />
                <div className="min-w-0 space-y-1">
                    <h1 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold text-foreground">
                        {isLoading ? ticker : stock?.name || ticker}
                        {stock?.sector && <span className="font-sans text-sm font-normal text-muted-foreground">{stock.sector}</span>}
                        <WatchlistButton ticker={ticker} className="self-center [&_svg]:size-5" />
                    </h1>
                    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-1">
                        <span className="font-display text-4xl font-semibold tabular-nums text-foreground">
                            {quote?.price != null ? quotePrice(quote.price, ticker) : stock?.price ?? "—"}</span>
                        <DayChange pct={quote?.price != null ? quote.change_pct : stock?.change_pct} className="tabular-nums text-sm" />
                        {quote?.live && open && (
                            <span className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-label="Live price">
                                <span className="size-1.5 rounded-full bg-q-risk-low animate-pulse" aria-hidden="true" />Live
                            </span>
                        )}
                    </p>
                    <p className="text-xs text-muted-foreground">Market cap {stock?.cap && stock.cap !== "N/A" ? stock.cap : "—"}</p>
                </div>
                </div>
                <div className="flex flex-col items-start gap-2 sm:items-end">
                    <VerdictBadge ticker={ticker} version={`${report?.generated_at ?? ""}|${stock?.risk ?? ""}`} />
                    {priceAsOf && (
                        <p className={cn("rounded border px-2 py-1 tabular-nums text-xs", quote?.as_of && !quote.live
                            ? "border-q-warning/30 bg-q-warning/10 text-q-warning" : "border-q-risk-low/30 bg-q-risk-low/10 text-q-risk-low")}>{priceAsOf}</p>
                    )}
                </div>
            </header>

            <nav aria-label="Sections of this page" className="max-md:fade-x sticky top-0 z-10 -mx-4 flex gap-6 overflow-x-auto border-b border-border bg-background px-4 md:-mx-6 md:px-6">
                {SECTIONS.map(([id, label]) => (
                    <a key={id} href={`#${id}`} onClick={() => pickSection(id)} aria-current={inView === id ? "location" : undefined}
                        className={cn("shrink-0 border-b-2 py-2.5 font-display text-sm font-semibold transition-colors",
                            inView === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground")}>{label}</a>
                ))}
            </nav>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                <div className="lg:col-span-2 space-y-6">
                    <div id="s-verdict" className="scroll-mt-14">
                        <VerdictCard ticker={ticker} version={`${report?.generated_at ?? ""}|${stock?.risk ?? ""}`} />
                    </div>
                    <div id="s-charts" className="scroll-mt-14 space-y-6">
                        <PriceChart ticker={ticker} />
                        {ticker.endsWith(".NS") && <ValuationChart ticker={ticker} />}
                        {ticker.endsWith(".NS") && <ResultsChart ticker={ticker} />}
                        {ticker.endsWith(".NS") && <BalanceSheet ticker={ticker} />}
                        <SegmentHistory ticker={ticker} />
                    </div>
                    <div id="s-peers" className="scroll-mt-14 space-y-6">
                        <StockCommentary ticker={ticker} />
                        <PeerTable ticker={ticker} />
                    </div>
                </div>
                <div className="space-y-6">
                    <YourPosition ticker={ticker} />
                    <KeyNumbers ticker={ticker} stock={stock} riskScore={riskScore} />
                    <Panel id="price-alert" title="Price alert" description="Get notified in the bell when the price crosses a level">
                        <div className="p-4"><PriceAlertForm ticker={ticker} /></div>
                    </Panel>
                </div>
            </div>

            <div id="s-holders" className="scroll-mt-14 grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                <TechnicalsCard ticker={ticker} />
                <ShareholdingCard ticker={ticker} />
            </div>

            <div id="s-research" className="scroll-mt-14 grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                <div className="lg:col-span-2"><ResearchReport ticker={ticker} risk={risk} /></div>
                <FilingCard ticker={ticker} />
            </div>
        </div>
    )
}
