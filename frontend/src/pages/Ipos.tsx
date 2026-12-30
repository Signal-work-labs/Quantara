import { useState } from "react"
import { Link } from "react-router-dom"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import ReminderButton from "@/components/ReminderButton"
import { Button } from "@/components/ui/button"
import { SearchInput } from "@/components/ui/field"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Amount, Change } from "@/components/ui/data"
import { rupees } from "@/lib/ipo"
import { ipoReminder, ipoSeries, useListedIpos, useMarketEvents, type Ipo } from "@/hooks/useMarketEvents"
import { day } from "@/lib/format"

type Stage = "open" | "upcoming" | "filed" | "listed"
const stageOf = (o: Ipo): Stage => o.status === "Open" ? "open" : o.status === "Upcoming" ? "upcoming"
    : o.status.startsWith("Prospectus filed") ? "filed" : "listed"
// Each stage shows only the columns that matter at that point, so no row is mostly dashes
const STAGES: { stage: Stage; title: string; description: string; cols: string[] }[] = [
    { stage: "open", title: "Open now", description: "You can apply through your broker until the closing date.", cols: ["Price", "Closes", "Subscribed"] },
    { stage: "upcoming", title: "Upcoming", description: "Dates are set; set a reminder for the opening day.", cols: ["Price", "Opens", "Closes", ""] },
    { stage: "filed", title: "Prospectus filed", description: "Filed with SEBI; dates and price aren't set yet. Open one to read the analysis.", cols: ["Filed"] },
    { stage: "listed", title: "Recently listed", description: "Now trading on NSE. A \"New listing\" may be a demerger or direct listing rather than an IPO.", cols: ["Listed", "Issue price"] },
]

function Name({ o }: { o: Ipo }) {
    const cls = "font-medium hover:text-primary"
    return (
        <Td sticky className="text-foreground">
            {o.symbol ? <Link to={`/ipos/${encodeURIComponent(o.symbol)}?series=${ipoSeries(o)}`} className={cls}>{o.company ?? o.symbol}</Link>
                : o.filing_id ? <Link to={`/ipos/filing/${o.filing_id}`} className={cls}>{o.company}</Link>
                    : o.document_url ? <a href={o.document_url} target="_blank" rel="noreferrer" className="hover:text-primary hover:underline">{o.company}</a> : o.company}
            <span className="block text-xs text-muted-foreground">
                {o.symbol}{/sme/i.test(o.segment ?? "") && <span className="ml-1 rounded bg-muted px-1 py-px font-medium">SME</span>}
                {o.status === "New listing" && <span className="ml-1 rounded bg-muted px-1 py-px font-medium">New listing</span>}
            </span>
        </Td>
    )
}

function cells(stage: Stage, o: Ipo) {
    const dim = "whitespace-nowrap text-muted-foreground"
    switch (stage) {
        case "open": return <><Td className={dim}>{rupees(o.price)}</Td><Td className={dim}>{day(o.end_date)}</Td>
            <Td className={dim}>{o.subscribed_times !== null ? `${+o.subscribed_times.toFixed(2)}x` : "—"}</Td></>
        case "upcoming": return <><Td className={dim}>{rupees(o.price)}</Td><Td className={dim}>{day(o.start_date)}</Td><Td className={dim}>{day(o.end_date)}</Td>
            <Td><ReminderButton event={ipoReminder(o)} /></Td></>
        case "filed": return <Td className={dim}>{o.status.replace("Prospectus filed ", "")}</Td>
        case "listed": return <><Td className={dim}>{day(o.listing_date)}</Td><Td className={dim}>{rupees(o.price)}</Td></>
    }
}

/** IPOs by stage (open, upcoming, prospectus filed, listed); each opens its own page with the analysis. */
export default function Ipos() {
    const [query, setQuery] = useState("")
    const { data, isLoading, isError, refetch } = useMarketEvents()
    const q = query.trim().toLowerCase()
    const rows = (data?.ipos ?? []).filter(o => !q || (o.company ?? "").toLowerCase().includes(q) || (o.symbol ?? "").toLowerCase().includes(q))
    return (
        <div className="mx-auto max-w-[1400px] space-y-6 p-4 md:p-6">
            <PageHeader title="IPOs" description="Open and upcoming issues, new prospectuses and recent NSE listings. Open one for its details and an analysis of the offer."
                info="Issue dates and prices as NSE publishes them. The analysis reads the offer document where NSE has the issue details; it is research, not advice." />
            <SearchInput aria-label="Search IPOs" value={query} onValueChange={setQuery} placeholder="Company or symbol…" className="w-full sm:w-72" />
            {isLoading && <Panel id="ipos" title="IPOs"><PanelSkeleton rows={6} /></Panel>}
            {isError && !data && <Notice tone="error" title="Couldn't load IPOs" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>} />}
            {data && (data.ipos === null ? <Panel id="ipos" title="IPOs"><PanelMessage>Unavailable from NSE right now.</PanelMessage></Panel>
                : rows.length === 0 ? <Panel id="ipos" title="IPOs"><PanelMessage>{q ? "No IPOs match that search." : "No IPOs to show."}</PanelMessage></Panel>
                    : STAGES.map(({ stage, title, description, cols }) => {
                        const here = rows.filter(o => stageOf(o) === stage)
                        if (!here.length) return null  // empty stages are hidden, not shown as "none"
                        return (
                            <Panel key={stage} id={`ipos-${stage}`} title={`${title} (${here.length})`} description={description}>
                                <Table label={title}>
                                    <THead><tr><Th sticky>Company</Th>{cols.map((c, i) => <Th key={i}>{c || <span className="sr-only">Reminder</span>}</Th>)}</tr></THead>
                                    <TBody>{here.map((o, i) => <Tr key={`${o.symbol ?? o.company}${i}`}><Name o={o} />{cells(stage, o)}</Tr>)}</TBody>
                                </Table>
                            </Panel>
                        )
                    }))}
            <ListedPanel />
        </div>
    )
}

/** Listings of the last 90 days from NSE's daily files: the issue price is NSE's previous close on listing day. */
function ListedPanel() {
    const { data: raw, isLoading, isError, refetch } = useListedIpos()
    const data = Array.isArray(raw) ? raw : null  // a partial payload must not crash the page
    return (
        <Panel id="ipos-listed" title="How recent listings did"
            description="Issue price, the first trade on listing day, and the return since. A demerger or direct listing shows its base price instead.">
            {isLoading ? <PanelSkeleton rows={5} /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load recent listings.</PanelMessage>
                : !data ? <PanelMessage>NSE's archive is unavailable right now.</PanelMessage>
                    : data.length === 0 ? <PanelMessage>No listings in the last 90 days.</PanelMessage> : (
                        <Table label="How recent listings did">
                            <THead><tr><Th sticky>Company</Th><Th>Listed</Th><Th numeric>Issue price</Th><Th numeric>Listing open</Th><Th numeric>Listing gain</Th><Th numeric>Price now</Th><Th numeric>Return since</Th></tr></THead>
                            <TBody>{data.map(o => (
                                <Tr key={o.symbol}>
                                    <Td sticky className="text-foreground">
                                        <Link to={`/research/${encodeURIComponent(o.symbol)}.NS`} className="font-medium hover:text-primary">{o.company ?? o.symbol}</Link>
                                        <span className="block text-xs text-muted-foreground">{o.symbol}</span>
                                    </Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.listing_date)}</Td>
                                    <Td numeric><Amount value={o.issue_price} /></Td>
                                    <Td numeric><Amount value={o.listing_open} /></Td>
                                    <Td numeric><Change value={o.listing_gain_pct} arrow /></Td>
                                    <Td numeric><Amount value={o.price} /></Td>
                                    <Td numeric><Change value={o.return_pct} arrow /></Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    )}
        </Panel>
    )
}
