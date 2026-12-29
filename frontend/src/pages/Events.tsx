import { useState } from "react"
import { Link, Navigate, useSearchParams } from "react-router-dom"
import { useWatchlist } from "@/hooks/useWatchlist"
import { usePortfolios } from "@/hooks/usePortfolios"
import { useMarketEvents, type CorporateAction, type Earnings } from "@/hooks/useMarketEvents"
import type { ReminderInput } from "@/hooks/useReminders"
import { cleanTickerDisplay } from "@/lib/currency"
import { day, withRupee } from "@/lib/format"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import ReminderButton from "@/components/ReminderButton"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { SearchInput } from "@/components/ui/field"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Segmented } from "@/components/ui/tabs"
import DeclaredResults from "@/components/DeclaredResults"

const TABS = ["Upcoming results", "Declared results", "Corporate actions"] as const
const DESCRIPTION: Record<(typeof TABS)[number], string> = {
    "Upcoming results": "Results dates, soonest first: announced board meetings, and expected dates where none is announced yet",
    "Declared results": "Quarterly results filed recently, with growth on last year",
    "Corporate actions": "Dividends, splits, bonuses and buybacks by ex-date (buy before it to qualify)",
}
const UNAVAILABLE = "Unavailable from NSE right now."
const name = (r: { ticker: string; company: string | null }) => r.company ?? cleanTickerDisplay(r.ticker)
const resultsReminder = (e: Earnings): ReminderInput => ({ ticker: e.ticker, kind: "results", event_date: e.date, label: `${name(e)}: results board meeting` })
const actionReminder = (a: CorporateAction): ReminderInput | null =>
    a.ex_date ? { ticker: a.ticker, kind: "corporate_action", event_date: a.ex_date, label: `${name(a)}: ex-date for ${withRupee(a.subject) ?? a.kind}` } : null

/** Ticker link with the company's full name under it. */
function Stock({ ticker, company }: { ticker: string; company: string | null }) {
    return (
        <>
            <Link to={`/research/${ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(ticker)}</Link>
            {company && <span className="block max-w-[260px] truncate text-xs text-muted-foreground">{company}</span>}
        </>
    )
}

/** Results dates and ex-dates for what you hold, soonest first. */
function YourHoldings({ earnings, actions }: { earnings: Earnings[]; actions: CorporateAction[] }) {
    const rows = [
        ...earnings.map(e => ({ date: e.date, ticker: e.ticker, company: e.company, what: "Results", detail: e.detail, reminder: resultsReminder(e) })),
        ...actions.map(a => ({ date: a.ex_date ?? "", ticker: a.ticker, company: a.company, what: a.kind, detail: a.subject, reminder: actionReminder(a) })),
    ].sort((a, b) => a.date.localeCompare(b.date))
    return (
        <Panel id="your-holdings" title="Your holdings" description="Upcoming results and corporate actions for stocks in your portfolios">
            {rows.length === 0 ? <PanelMessage>No upcoming results or corporate actions for your holdings.</PanelMessage> : (
                <Table label="Events for your holdings">
                    <THead><tr><Th>Date</Th><Th>Stock</Th><Th>Event</Th><Th>Details</Th><Th><span className="sr-only">Reminder</span></Th></tr></THead>
                    <TBody>{rows.map((r, i) => (
                        <Tr key={`${r.ticker}${r.what}${i}`}>
                            <Td className="whitespace-nowrap text-muted-foreground">{day(r.date)}</Td>
                            <Td><Stock ticker={r.ticker} company={r.company} /></Td>
                            <Td className="whitespace-nowrap"><Badge>{r.what}</Badge></Td>
                            <Td className="min-w-56 text-muted-foreground">{withRupee(r.detail)}</Td>
                            <Td><ReminderButton event={r.reminder} /></Td>
                        </Tr>
                    ))}</TBody>
                </Table>
            )}
        </Panel>
    )
}

export default function Events() {
    const [params] = useSearchParams()
    const [tab, setTab] = useState<(typeof TABS)[number]>("Upcoming results")
    const [mineOnly, setMineOnly] = useState(false)
    const [query, setQuery] = useState("")
    const { data: watchlist = [] } = useWatchlist()
    const { data: portfolios = [] } = usePortfolios()
    const { data, isLoading, isError, refetch } = useMarketEvents()
    if (params.get("tab") === "ipos") return <Navigate to="/ipos" replace />  // old links; IPOs moved under Markets

    const held = new Set(portfolios.flatMap(p => p.positions ?? []).filter(p => (p.shares ?? 0) > 0).map(p => p.ticker))
    const mine = new Set([...held, ...watchlist.map(w => w.ticker)])
    const q = query.trim().toLowerCase()
    const shown = <T extends { ticker: string; company: string | null }>(rows: T[]) => rows.filter(r =>
        (!mineOnly || mine.has(r.ticker)) && (!q || r.ticker.toLowerCase().includes(q) || (r.company ?? "").toLowerCase().includes(q)))
    const earnings = shown(data?.earnings ?? [])
    const actions = shown(data?.corporate_actions ?? [])

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Dates and figures as NSE publishes them. Companies sometimes move a results date, so check close to the day. A reminder arrives the afternoon before, in the bell (and by Slack or email if you turned those on)."
                title="Events" description="Results dates, declared results and corporate actions, from NSE."
                actions={<Button asChild variant="outline" size="sm"><Link to="/ipos">IPOs</Link></Button>} />
            {data && held.size > 0 && (
                <YourHoldings earnings={(data.earnings ?? []).filter(e => held.has(e.ticker))} actions={(data.corporate_actions ?? []).filter(a => held.has(a.ticker))} />
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <Segmented label="Event type" value={tab} onValueChange={setTab} items={TABS.map(t => ({ value: t, label: t }))} className="flex-wrap" />
                <div className="flex flex-wrap items-center gap-3">
                    <SearchInput aria-label="Search events by stock or company" value={query} onValueChange={setQuery} placeholder="Search a stock or company…" className="w-full sm:w-64" />
                    <Checkbox checked={mineOnly} onCheckedChange={setMineOnly} label="Holdings and watchlist only" />
                </div>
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
                    {tab === "Declared results" && <DeclaredResults only={mineOnly ? mine : null} query={query} />}
                    {tab === "Upcoming results" && (data.earnings === null ? <PanelMessage>{UNAVAILABLE}</PanelMessage> : earnings.length === 0 ? <PanelMessage>{q ? "No upcoming results match that search." : "No upcoming results."}</PanelMessage> : (
                        <Table>
                            <THead><tr><Th>Date</Th><Th>Stock</Th><Th>Company</Th><Th><span className="sr-only">Reminder</span></Th></tr></THead>
                            <TBody>{earnings.map(e => (
                                <Tr key={`${e.ticker}${e.date}`}>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(e.date)}</Td>
                                    <Td><Link to={`/research/${e.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(e.ticker)}</Link>{held.has(e.ticker) && <Badge className="ml-2">You hold</Badge>}</Td>
                                    <Td className="text-muted-foreground">{e.company}</Td>
                                    <Td><ReminderButton event={resultsReminder(e)} /></Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    ))}
                    {tab === "Corporate actions" && (data.corporate_actions === null ? <PanelMessage>{UNAVAILABLE}</PanelMessage> : actions.length === 0 ? <PanelMessage>{q ? "No corporate actions match that search." : "No upcoming corporate actions."}</PanelMessage> : (
                        <Table>
                            <THead><tr><Th>Ex-date</Th><Th>Stock</Th><Th>Company</Th><Th>Type</Th><Th>Details</Th><Th><span className="sr-only">Reminder</span></Th></tr></THead>
                            <TBody>{actions.map((a, i) => (
                                <Tr key={`${a.ticker}${i}`}>
                                    <Td className="whitespace-nowrap text-muted-foreground">{day(a.ex_date)}</Td>
                                    <Td><Link to={`/research/${a.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(a.ticker)}</Link>{held.has(a.ticker) && <Badge className="ml-2">You hold</Badge>}</Td>
                                    <Td className="text-muted-foreground">{a.company ?? "—"}</Td>
                                    <Td><Badge>{a.kind}</Badge></Td>
                                    <Td className="min-w-56 text-muted-foreground">{withRupee(a.subject)}</Td>
                                    <Td><ReminderButton event={actionReminder(a)} /></Td>
                                </Tr>
                            ))}</TBody>
                        </Table>
                    ))}
                </div>
                </Panel>
            )}
        </div>
    )
}
