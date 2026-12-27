import { useState } from "react"
import { Link } from "react-router-dom"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import ReminderButton from "@/components/ReminderButton"
import { Button } from "@/components/ui/button"
import { SearchInput } from "@/components/ui/field"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { ipoReminder, ipoSeries, useMarketEvents } from "@/hooks/useMarketEvents"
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
                                            : o.document_url ? <a href={o.document_url} target="_blank" rel="noreferrer" className="hover:text-primary hover:underline">{o.company}</a> : o.company}
                                        {o.symbol && <span className="block text-xs text-muted-foreground">{o.symbol}</span>}
                                    </Td>
                                    <Td className="text-muted-foreground">{o.status}{o.subscribed_times !== null && ` (${o.subscribed_times}x)`}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.start_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.end_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.listing_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{o.price ?? "—"}</Td>
                                    <Td className="text-muted-foreground">{o.segment ?? "—"}</Td>
                                    <Td><ReminderButton event={ipoReminder(o)} /></Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    )}
                </Panel>
            )}
        </div>
    )
}
