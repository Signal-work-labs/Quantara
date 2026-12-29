import { Link, useParams, useSearchParams } from "react-router-dom"
import { ChevronLeft } from "lucide-react"
import IpoAnalysisPanel from "@/components/IpoAnalysisPanel"
import LotCalculator from "@/components/LotCalculator"
import { rupees, upperPrice } from "@/lib/ipo"
import PageHeader from "@/components/PageHeader"
import Panel from "@/components/Panel"
import ReminderButton from "@/components/ReminderButton"
import { ipoReminder, ipoSeries, useMarketEvents } from "@/hooks/useMarketEvents"
import { day } from "@/lib/format"

/** One IPO: its dates and price, a reminder, and the AI read of the offer. */
export default function IpoDetail() {
    const { symbol = "" } = useParams()
    const [params] = useSearchParams()
    const { data, isLoading } = useMarketEvents()
    const ipo = data?.ipos?.find(o => o.symbol?.toUpperCase() === symbol.toUpperCase())
    const series = params.get("series") === "SME" || (ipo && ipoSeries(ipo) === "SME") ? "SME" : "EQ"
    const facts: [string, string][] = ipo ? [
        ["Status", `${ipo.status}${ipo.subscribed_times !== null ? `, subscribed ${+ipo.subscribed_times.toFixed(2)}x` : ""}`],
        ["Opens", day(ipo.start_date)], ["Closes", day(ipo.end_date)], ["Lists", day(ipo.listing_date)],
        ["Price", rupees(ipo.price)], ["Segment", ipo.segment ?? "—"],
    ] : []
    return (
        <div className="mx-auto max-w-[1100px] space-y-6 p-4 md:p-6">
            <Link to="/ipos" className="inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline"><ChevronLeft className="size-4" aria-hidden="true" />All IPOs</Link>
            <PageHeader title={ipo?.company ?? symbol} description={`${symbol} · ${series === "SME" ? "SME" : "Mainboard"} IPO on NSE`}
                actions={ipo && <ReminderButton event={ipoReminder(ipo)} />} />
            {ipo && (
                <Panel id="ipo-facts" title="The issue" action={<span className="flex gap-4">
                    {ipo.filing_id && <Link to={`/ipos/filing/${ipo.filing_id}`} className="text-xs font-medium text-primary hover:underline">Checked facts from the prospectus</Link>}
                    {ipo.document_url && <a href={ipo.document_url} target="_blank" rel="noreferrer" className="text-xs font-medium text-primary hover:underline">Offer document</a>}
                </span>}>
                    <dl className="grid grid-cols-2 gap-3 p-4 pt-3 sm:grid-cols-3">
                        {facts.map(([label, value]) => (
                            <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm font-semibold text-foreground">{value}</dd></div>
                        ))}
                    </dl>
                </Panel>
            )}
            {ipo && series === "EQ" && ipo.status !== "New listing" && (
                <Panel id="ipo-lots" title="Lot calculator" description="Lots and money for each investor category.">
                    <LotCalculator price={upperPrice(ipo.price)} />
                </Panel>
            )}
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
