import { Fragment, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link, useSearchParams } from "react-router-dom"
import apiClient from "@/lib/api"
import { useWatchlist } from "@/hooks/useWatchlist"
import { cleanTickerDisplay } from "@/lib/currency"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Segmented } from "@/components/ui/tabs"
import IpoAnalysisPanel from "@/components/IpoAnalysisPanel"
import DeclaredResults from "@/components/DeclaredResults"

interface Earnings { ticker: string; company: string | null; date: string; detail: string | null }
interface Action { ticker: string; company: string | null; subject: string | null; kind: string; ex_date: string | null; record_date: string | null }
interface Ipo { symbol: string | null; company: string | null; status: string; start_date: string | null; end_date: string | null; listing_date: string | null; price: string | null; segment: string | null; subscribed_times: number | null; document_url?: string | null; analysable?: boolean }
interface MarketEvents { earnings: Earnings[] | null; corporate_actions: Action[] | null; ipos: Ipo[] | null }

const TABS = ["Upcoming results", "Declared results", "Corporate actions", "IPOs"] as const
const day = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—")
const Stock = ({ ticker }: { ticker: string }) => <Link to={`/research/${ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(ticker)}</Link>
const Empty = ({ text }: { text: string }) => <PanelMessage>{text}</PanelMessage>
const DESCRIPTION: Record<(typeof TABS)[number], string> = {
    "Upcoming results": "Results dates, soonest first: announced board meetings, and expected dates where none is announced yet",
    "Declared results": "Quarterly results filed recently, with growth on last year",
    "Corporate actions": "Dividends, splits, bonuses and buybacks by ex-date (buy before it to qualify)",
    IPOs: "Upcoming issues and new NSE listings. Where NSE's issue details are available, Analyze reads the offer document",
}
const UNAVAILABLE = "Unavailable from NSE right now."

export default function Events() {
    const [params] = useSearchParams()
    const [tab, setTab] = useState<(typeof TABS)[number]>(params.get("tab") === "ipos" ? "IPOs" : "Upcoming results")
    const [mineOnly, setMineOnly] = useState(false)
    const [openIpo, setOpenIpo] = useState<string | null>(null)
    const { data: watchlist = [] } = useWatchlist()
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["market", "events"],
        queryFn: async () => (await apiClient.get<MarketEvents>("/market/events")).data,
        staleTime: 10 * 60 * 1000,
    })
    const watched = new Set(watchlist.map(w => w.ticker))
    const mine = <T extends { ticker: string }>(rows: T[]) => (mineOnly ? rows.filter(r => watched.has(r.ticker)) : rows)
    const earnings = mine(data?.earnings ?? [])
    const actions = mine(data?.corporate_actions ?? [])

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Dates and figures as NSE publishes them. Companies sometimes move a results date, so check close to the day." title="Events" description="Results dates, declared results, corporate actions and IPOs, from NSE." />
            <div className="flex flex-wrap items-center justify-between gap-3">
                <Segmented label="Event type" value={tab} onValueChange={setTab} items={TABS.filter(t => t !== "IPOs" || data?.ipos != null).map(t => ({ value: t, label: t }))} className="flex-wrap" />
                {tab !== "IPOs" && <Checkbox checked={mineOnly} onCheckedChange={setMineOnly} label="Watchlist only" />}
            </div>
            {isLoading && <Panel id="events" title={tab}><PanelSkeleton rows={6} /></Panel>}
            {isError && !data && (
                <Panel id="events" title={tab}>
                    <div className="p-4"><Notice tone="error" title="Couldn't load events" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>} /></div>
                </Panel>
            )}
            {data && (
                <Panel id="events" title={tab} description={DESCRIPTION[tab]}>
                <div>
                    {tab === "Declared results" && <DeclaredResults only={mineOnly ? watched : null} />}
                    {tab === "Upcoming results" && (data.earnings === null ? <Empty text={UNAVAILABLE} /> : earnings.length === 0 ? <Empty text="No upcoming results." /> : (
                        <Table>
                            <THead><tr><Th>Date</Th><Th>Stock</Th><Th>Company</Th></tr></THead>
                            <TBody>{earnings.map(e => (
                                <Tr key={`${e.ticker}${e.date}`}>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(e.date)}</Td>
                                    <Td><Stock ticker={e.ticker} /></Td>
                                    <Td className="text-muted-foreground">{e.company}</Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    ))}
                    {tab === "Corporate actions" && (data.corporate_actions === null ? <Empty text={UNAVAILABLE} /> : actions.length === 0 ? <Empty text="No upcoming corporate actions." /> : (
                        <Table>
                            <THead><tr><Th>Ex-date</Th><Th>Stock</Th><Th>Type</Th><Th>Details</Th></tr></THead>
                            <TBody>{actions.map((a, i) => (
                                <Tr key={`${a.ticker}${i}`}>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(a.ex_date)}</Td>
                                    <Td><Stock ticker={a.ticker} /></Td>
                                    <Td><Badge>{a.kind}</Badge></Td>
                                    <Td className="text-muted-foreground">{a.subject}</Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    ))}
                    {tab === "IPOs" && (data.ipos === null ? <Empty text={UNAVAILABLE} /> : data.ipos.length === 0 ? <Empty text="No IPOs to show." /> : (
                        <Table>
                            <THead><tr><Th>Company</Th><Th>Status</Th><Th>Open</Th><Th>Close</Th><Th>Listed</Th><Th>Price</Th><Th>Segment</Th><Th><span className="sr-only">Analysis</span></Th></tr></THead>
                            <TBody>{data.ipos.map((o, i) => {
                                const key = `${o.symbol}${i}`
                                const series = (o.segment ?? "").toUpperCase().includes("SME") ? "SME" : "EQ"
                                return (<Fragment key={key}>
                                <Tr>
                                    <Td className="text-foreground">{o.document_url ? <a href={o.document_url} target="_blank" rel="noreferrer" className="hover:text-primary hover:underline">{o.company}</a> : o.company}</Td>
                                    <Td className="text-muted-foreground">{o.status}{o.subscribed_times !== null && ` (${o.subscribed_times}x)`}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.start_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.end_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(o.listing_date)}</Td>
                                    <Td className="whitespace-nowrap text-muted-foreground">{o.price ?? "—"}</Td>
                                    <Td className="text-muted-foreground">{o.segment ?? "—"}</Td>
                                    <Td>{o.symbol && o.analysable !== false && (
                                        <Button variant="outline" size="xs" aria-expanded={openIpo === key} onClick={() => setOpenIpo(openIpo === key ? null : key)}>
                                            {openIpo === key ? "Hide" : "Analyze"}
                                        </Button>
                                    )}</Td>
                                </Tr>
                                {openIpo === key && o.symbol && o.analysable !== false && (
                                    <tr className="bg-background/40"><td colSpan={8} className="p-4"><IpoAnalysisPanel symbol={o.symbol} series={series} /></td></tr>
                                )}
                                </Fragment>)
                            })}</TBody>
                        </Table>
                    ))}
                </div>
                </Panel>
            )}
        </div>
    )
}
