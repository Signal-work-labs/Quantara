import { Link, useParams, useSearchParams } from "react-router-dom"
import { ArrowRight, ChevronLeft } from "lucide-react"
import IpoAnalysisPanel from "@/components/IpoAnalysisPanel"
import { AnchorPanel, CompanyPanel, IssuePanel, LotsPanel, SubscriptionPanel, TimelinePanel } from "@/components/IpoIssue"
import PageHeader from "@/components/PageHeader"
import Panel from "@/components/Panel"
import ReminderButton from "@/components/ReminderButton"
import { Amount, Change } from "@/components/ui/data"
import { ipoReminder, ipoSeries, useIssueFacts, useListedIpos, useMarketEvents } from "@/hooks/useMarketEvents"

/** One IPO: its dates and price, a reminder, and the AI read of the offer. */
export default function IpoDetail() {
    const { symbol = "" } = useParams()
    const [params] = useSearchParams()
    const { data, isLoading } = useMarketEvents()
    const ipo = data?.ipos?.find(o => o.symbol?.toUpperCase() === symbol.toUpperCase())
    const series = params.get("series") === "SME" || (ipo && ipoSeries(ipo) === "SME") ? "SME" : "EQ"
    // NSE has no issue details for a direct listing or demerger ("New listing"): nothing to fetch
    const hasIssue = !isLoading && ipo?.analysable !== false && ipo?.status !== "New listing"
    const { data: facts } = useIssueFacts(symbol, series, hasIssue)
    const listed = ipo?.status === "Listed" || ipo?.status === "New listing"
    const links = ipo && <span className="flex gap-4">
        {ipo.filing_id && <Link to={`/ipos/filing/${ipo.filing_id}`} className="text-xs font-medium text-primary hover:underline">Checked facts from the prospectus</Link>}
        {(facts?.rhp_url ?? ipo.document_url) && <a href={(facts?.rhp_url ?? ipo.document_url)!} target="_blank" rel="noreferrer" className="text-xs font-medium text-primary hover:underline">Offer document</a>}
    </span>
    return (
        <div className="mx-auto max-w-[1100px] space-y-6 p-4 md:p-6">
            <Link to="/ipos" className="inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline"><ChevronLeft className="size-4" aria-hidden="true" />All IPOs</Link>
            <PageHeader title={ipo?.company ?? symbol} description={`${symbol} · ${series === "SME" ? "SME" : "Mainboard"} IPO on NSE`}
                actions={ipo && <ReminderButton event={ipoReminder(ipo)} />} />
            {listed && <NowTrading symbol={ipo.symbol!} />}
            {ipo && <IssuePanel ipo={ipo} facts={facts} actions={links} />}
            {ipo && (
                <div className="grid gap-6 lg:grid-cols-2">
                    <TimelinePanel ipo={ipo} facts={facts} />
                    {facts && <SubscriptionPanel facts={facts} />}
                </div>
            )}
            {hasIssue && ipo && !listed && <LotsPanel facts={facts} sme={series === "SME"} />}
            {facts?.anchor_report_url && <AnchorPanel url={facts.anchor_report_url} />}
            {hasIssue && ipo && <CompanyPanel symbol={symbol} series={series} facts={facts} />}
            <Panel id="ipo-analysis" title="Analysis" description="From NSE's issue data and the prospectus. Research, not personalised advice.">
                <div className="p-4 pt-3">
                    {/* wait for the list: it sets the series and the filing number, and each fresh analysis is a paid call */}
                    {isLoading ? <p role="status" className="text-sm text-muted-foreground">Loading the issue…</p> : ipo?.analysable === false
                        ? <p className="text-sm text-muted-foreground">NSE hasn't published this issue's details yet, so there's nothing to analyse. The offer document has the full picture.</p>
                        : <IpoAnalysisPanel symbol={symbol} series={series} filingId={ipo?.filing_id} />}
                </div>
            </Panel>
        </div>
    )
}

/** A listed IPO is a stock now: link to its page, and how the listing went when NSE's listings archive has it. */
function NowTrading({ symbol }: { symbol: string }) {
    const { data } = useListedIpos()
    const l = Array.isArray(data) ? data.find(x => x.symbol.toUpperCase() === symbol.toUpperCase()) : undefined
    return (
        <Panel id="ipo-trading" title="Now trading" description="This IPO has listed, so it trades like any other stock."
            action={<Link to={`/research/${encodeURIComponent(symbol)}.NS`} className="inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline">
                Open its stock page<ArrowRight className="size-4" aria-hidden="true" /></Link>}>
            {l && (
                <dl className="grid grid-cols-2 gap-3 p-4 pt-3 sm:grid-cols-4">
                    {([["Issue price", <Amount value={l.issue_price} />], ["Listing gain", <Change value={l.listing_gain_pct} arrow />],
                       ["Price now", <Amount value={l.price} />], ["Return since", <Change value={l.return_pct} arrow />]] as const).map(([label, value]) => (
                        <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm font-semibold text-foreground">{value}</dd></div>
                    ))}
                </dl>
            )}
        </Panel>
    )
}
