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
import { ipoReminder, ipoSeries, useListedIpos, useMarketEvents } from "@/hooks/useMarketEvents"
import { day } from "@/lib/format"

/** Upcoming issues and new listings; each opens its own page with the analysis. */
export default function Ipos() {
    const [query, setQuery] = useState("")
    const { data, isLoading, isError, refetch } = useMarketEvents()
    const q = query.trim().toLowerCase()
    const rows = (data?.ipos ?? []).filter(o => !q || (o.company ?? "").toLowerCase().includes(q) || (o.symbol ?? "").toLowerCase().includes(q))
    return (
        <div className="mx-auto max-w-[1400px] space-y-6 p-4 md:p-6">
            <PageHeader title="IPOs" description="Upcoming issues and new NSE listings. Open one for its details and an analysis of the offer."
                info="Issue dates and prices as NSE publishes them. The analysis reads the offer document where NSE has the issue details; it is research, not advice." />
            <SearchInput aria-label="Search IPOs" value={query} onValueChange={setQuery} placeholder="Company or symbol…" className="w-full sm:w-72" />
            {isLoading && <Panel id="ipos" title="IPOs"><PanelSkeleton rows={6} /></Panel>}
            {isError && !data && <Notice tone="error" title="Couldn't load IPOs" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>} />}
            {data && (
                <Panel id="ipos" title={`${rows.length} IPO${rows.length === 1 ? "" : "s"}`}>
                    {data.ipos === null ? <PanelMessage>Unavailable from NSE right now.</PanelMessage>
                        : rows.length === 0 ? <PanelMessage>{q ? "No IPOs match that search." : "No IPOs to show."}</PanelMessage> : (
                        <Table label="IPOs">
                            <THead><tr><Th sticky>Company</Th><Th>Status</Th><Th>Open</Th><Th>Close</Th><Th>Listed</Th><Th>Price</Th><Th>Segment</Th><Th><span className="sr-only">Reminder</span></Th></tr></THead>
                            <TBody>{rows.map((o, i) => (
                                <Tr key={`${o.symbol}${i}`}>
                                    <Td sticky className="text-foreground">
                                        {o.symbol
                                            ? <Link to={`/ipos/${encodeURIComponent(o.symbol)}?series=${ipoSeries(o)}`} className="font-medium hover:text-primary">{o.company ?? o.symbol}</Link>
                                            : o.filing_id ? <Link to={`/ipos/filing/${o.filing_id}`} className="font-medium hover:text-primary">{o.company}</Link>
                                                : o.document_url ? <a href={o.document_url} target="_blank" rel="noreferrer" className="hover:text-primary hover:underline">{o.company}</a> : o.company}
                                        {o.symbol && <span className="block text-xs text-muted-foreground">{o.symbol}</span>}
                                    </Td>
                                    <Td className="text-muted-foreground">{o.status}{o.subscribed_times !== null && ` (${+o.subscribed_times.toFixed(2)}x)`}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.start_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.end_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.listing_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{rupees(o.price)}</Td>
                                    <Td className="text-muted-foreground">{o.segment ?? "—"}</Td>
                                    <Td><ReminderButton event={ipoReminder(o)} /></Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    )}
                </Panel>
            )}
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
