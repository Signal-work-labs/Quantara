import { useState } from "react"
import { Link } from "react-router-dom"
import { ChevronRight, FileText, Filter, Receipt } from "lucide-react"
import PageHeader from "@/components/PageHeader"
import MarketToday from "@/components/dashboard/MarketToday"
import NetWorth from "@/components/dashboard/NetWorth"
import ThisMonth from "@/components/dashboard/ThisMonth"
import GetStarted from "@/components/dashboard/GetStarted"
import SinceLastVisit from "@/components/dashboard/SinceLastVisit"
import WatchlistPanel from "@/components/dashboard/WatchlistPanel"
import SignalsPanel from "@/components/dashboard/SignalsPanel"
import IdeasPanel from "@/components/dashboard/IdeasPanel"
import MarketPulse from "@/components/dashboard/MarketPulse"
import MoversChart from "@/components/dashboard/MoversChart"
import SectorHeatmap from "@/components/dashboard/SectorHeatmap"
import { Notice } from "@/components/ui/feedback"
import { cn } from "@/lib/utils"
import { useUserProfile } from "@/hooks/useUserProfile"
import PortfolioUpdatesCard from "@/components/PortfolioUpdatesCard"
import TrackRecordCard from "@/components/TrackRecordCard"

const today = () => new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })
const HINT_KEY = "quantara-hide-risk-hint"

const INVESTIGATE = [
    { to: "/explorer", icon: Filter, title: "Find stocks", text: "Screen NSE stocks by your own rules", tone: "bg-sec-research/10 text-sec-research" },
    { to: "/filings", icon: FileText, title: "Filings & earnings calls", text: "Company filings and call transcripts as they land", tone: "bg-sec-market/10 text-sec-market" },
    { to: "/tax", icon: Receipt, title: "Tax harvesting", text: "Book gains within the ₹1.25 lakh yearly LTCG exemption", tone: "bg-sec-wealth/10 text-sec-wealth" },
]

/** Answers, in order: what changed in the market, what I follow, what needs my attention, how is my money, and where
 *  to look next. */
export default function Dashboard() {
    const { data: profile } = useUserProfile()
    const riskLevel = profile?.risk_level ?? "Moderate"
    const [hideHint, setHideHint] = useState(() => { try { return localStorage.getItem(HINT_KEY) === "1" } catch { return false } })
    const dismiss = () => { setHideHint(true); try { localStorage.setItem(HINT_KEY, "1") } catch { /* private window: shows again next visit */ } }

    return (
        <div className="mx-auto max-w-[1400px] space-y-6 p-4 md:p-6">
            <PageHeader info="Your daily overview: the market today, your watchlist, what changed since your last visit, and your money across every portfolio." title="Home" description={today()} />

            {profile && !profile.risk_level && !hideHint && (
                <Notice tone="info" onDismiss={dismiss}>
                    Verdicts and ideas assume a moderate risk profile. <Link to="/account">Set your own</Link> to tailor them.
                </Notice>
            )}

            <GetStarted />
            <MarketToday />

            <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-3">
                <div className="lg:col-span-2"><NetWorth /></div>
                <MarketPulse />
            </div>

            <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-3">
                <div className="lg:col-span-2"><SectorHeatmap /></div>
                <MoversChart />
            </div>

            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
                <section aria-labelledby="following" className="space-y-4 lg:col-span-2">
                    <h2 id="following" className="text-xl font-semibold text-foreground">What you follow</h2>
                    <WatchlistPanel />
                </section>
                <section aria-labelledby="attention" className="space-y-4">
                    <h2 id="attention" className="text-xl font-semibold text-foreground">What needs attention</h2>
                    <SinceLastVisit />
                    <ThisMonth />
                </section>
            </div>

            <PortfolioUpdatesCard />

            <section aria-labelledby="investigate" className="space-y-3">
                <h2 id="investigate" className="text-xl font-semibold text-foreground">Where to investigate</h2>
                <ul className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {INVESTIGATE.map(({ to, icon: Icon, title, text, tone }) => (
                        <li key={to}>
                            <Link to={to} className="group flex h-full items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:border-primary/40 hover:bg-accent/40">
                                <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", tone)}><Icon className="size-5" aria-hidden="true" /></span>
                                <span className="min-w-0 flex-1">
                                    <span className="block font-display text-base font-semibold text-foreground">{title}</span>
                                    <span className="block text-xs text-muted-foreground">{text}</span>
                                </span>
                                <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
                            </Link>
                        </li>
                    ))}
                </ul>
            </section>

            <IdeasPanel riskLevel={riskLevel} />
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
                <SignalsPanel />
                <TrackRecordCard />
            </div>
        </div>
    )
}
