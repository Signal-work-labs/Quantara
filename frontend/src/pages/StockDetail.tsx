import { Link, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { timeAgo } from "@/lib/utils"
import { cleanTickerDisplay, getMarketLabel, isIndianAsset } from "@/lib/currency"
import type { RiskAnalysis, StockSearchItem } from "@/types/api"
import DayChange from "@/components/DayChange"
import WatchlistButton from "@/components/WatchlistButton"
import VerdictCard from "@/components/VerdictCard"
import PriceChart from "@/components/PriceChart"
import ValuationChart from "@/components/ValuationChart"
import ResultsChart from "@/components/ResultsChart"
import StockCommentary from "@/components/StockCommentary"
import PeerTable from "@/components/PeerTable"
import PriceAlertForm from "@/components/PriceAlertForm"
import TechnicalsCard from "@/components/TechnicalsCard"
import ShareholdingCard from "@/components/ShareholdingCard"
import FilingCard from "@/components/FilingCard"
import Panel from "@/components/Panel"
import KeyNumbers from "@/components/stock/KeyNumbers"
import YourPosition from "@/components/stock/YourPosition"
import ResearchReport from "@/components/stock/ResearchReport"
import { useResearch } from "@/hooks/useResearch"
import { quotePrice, quoteTime, useLiveQuote } from "@/hooks/useLiveQuote"

/** One stock: what it is and costs, the call, how risky it is, how it has moved, and the research behind it. */
// The page is long: these jump to each part (the ids are on wrappers here, not inside the cards)
const SECTIONS = [["s-verdict", "Verdict"], ["s-charts", "Charts"], ["s-peers", "Against peers"],
    ["s-holders", "Technicals & holders"], ["s-research", "Research & filings"]] as const

export default function StockDetail() {
    const ticker = (useParams().ticker || "").toUpperCase()
    const { data: report } = useResearch(ticker)
    const { data: quote, open } = useLiveQuote(ticker)

    const { data: stock, isLoading } = useQuery({
        queryKey: ["stockMetadata", ticker],
        queryFn: async () => {
            // track: opening a listed-but-untracked stock starts its price and risk jobs
            const res = await apiClient.get<{ stocks: StockSearchItem[] }>("/stocks/search", { params: { query: ticker, track: true } })
            return res.data.stocks?.find(s => s.ticker.toUpperCase() === ticker) ?? null
        },
        enabled: !!ticker,
    })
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

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <header className="flex flex-wrap items-end justify-between gap-4">
                <div className="min-w-0 space-y-1">
                    <p className="text-xs text-muted-foreground">
                        {cleanTickerDisplay(ticker)} · {isIndianAsset(ticker) ? getMarketLabel(ticker) : "US"}{stock?.sector ? ` · ${stock.sector}` : ""}
                    </p>
                    <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
                        {isLoading ? ticker : stock?.name || ticker}
                        <WatchlistButton ticker={ticker} className="[&_svg]:size-5" />
                    </h1>
                    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-1">
                        <span className="text-4xl font-semibold tracking-tight tabular-nums text-foreground">
                            {quote?.price != null ? quotePrice(quote.price, ticker) : stock?.price ?? "—"}</span>
                        <DayChange pct={quote?.price != null ? quote.change_pct : stock?.change_pct} className="text-base" />
                        {quote?.live && open && (
                            <span className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-label="Live price">
                                <span className="size-1.5 rounded-full bg-q-risk-low animate-pulse" aria-hidden="true" />Live
                            </span>
                        )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                        Market cap {stock?.cap && stock.cap !== "N/A" ? stock.cap : "—"}
                        {quote?.as_of ? ` · price as of ${quoteTime(quote.as_of)}${quote.live ? "" : " (no fresh quote right now)"}`
                            : stock?.price_updated_at && ` · price from ${timeAgo(stock.price_updated_at)}`}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 text-sm">
                    <Link to={`/compare?tickers=${encodeURIComponent(ticker)}`} className="rounded-md border border-border px-3 py-1.5 hover:bg-muted">Compare</Link>
                    <Link to={`/risk/${ticker}`} className="rounded-md border border-border px-3 py-1.5 hover:bg-muted">Risk breakdown</Link>
                </div>
            </header>

            <nav aria-label="Sections of this page" className="sticky top-0 z-10 -mx-4 md:-mx-6 px-4 md:px-6 py-2 bg-background border-b border-border/60 flex gap-4 overflow-x-auto text-sm">
                {SECTIONS.map(([id, label]) => (
                    <a key={id} href={`#${id}`} className="shrink-0 text-muted-foreground hover:text-foreground">{label}</a>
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
