import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import apiClient, { apiErrorDetail } from "@/lib/api"
import { useWatchlist } from "@/hooks/useWatchlist"
import { cleanTickerDisplay } from "@/lib/currency"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { SearchInput } from "@/components/ui/field"
import { Chips, Segmented } from "@/components/ui/tabs"
import { withRupee } from "@/lib/format"

type Kind = "transcript" | "recording" | "schedule"
interface Concall { ticker: string; company: string | null; kind: Kind; summary: string | null; filed_at: string | null; pdf_url: string | null }
interface Summary extends Concall {
    quarter: string; tone: "Positive" | "Neutral" | "Cautious" | null; summary: string; guidance: string
    highlights: string[]; concerns: string[]
    segments?: { name: string; revenue: string; growth: string; margin: string }[]
    kpis?: { name: string; value: string; change: string }[]
}

const RANGES = [[1, "Today"], [7, "7 days"], [30, "30 days"]] as const
const KINDS: [Kind | null, string][] = [[null, "All"], ["transcript", "Transcripts"], ["recording", "Recordings"], ["schedule", "Schedules"]]
const KIND_LABEL: Record<Kind, string> = { transcript: "Transcript", recording: "Recording", schedule: "Call scheduled" }
const TONE: Record<string, string> = {
    Positive: "text-q-risk-low border-q-risk-low/40 bg-q-risk-low/10",
    Neutral: "text-muted-foreground border-border",
    Cautious: "text-q-warning border-q-warning/40 bg-q-warning/10",
}
const time = (s: string | null) => (s ? new Date(s.replace(" ", "T")).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—")

function CallSummary({ ticker }: { ticker: string }) {
    const symbol = cleanTickerDisplay(ticker)
    const { data, isLoading, isError, error } = useQuery({
        queryKey: ["concallSummary", symbol],
        queryFn: async () => (await apiClient.get<Summary>(`/market/concalls/${encodeURIComponent(symbol)}/summary`)).data,
        staleTime: 60 * 60 * 1000,
        retry: false,
    })
    if (isLoading) return <p role="status" className="text-sm text-muted-foreground">Reading the transcript… this can take a minute.</p>
    if (isError || !data) return <p role="alert" className="text-sm text-muted-foreground">{apiErrorDetail(error) ?? "Couldn't summarise this call."}</p>
    return (
        <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                {data.tone && <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${TONE[data.tone]}`}>{data.tone} tone</span>}
                {data.quarter && <span className="text-xs text-muted-foreground">{data.quarter}</span>}
            </div>
            {data.summary && <p className="text-foreground">{data.summary}</p>}
            {data.guidance && <p className="text-muted-foreground"><span className="font-semibold text-foreground">Guidance: </span>{data.guidance}</p>}
            {!!data.segments?.length && <div>
                <h4 className="font-semibold text-foreground">Segments</h4>
                <div className="mt-1 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                        <thead className="text-muted-foreground"><tr>
                            <th scope="col" className="py-1 pr-3 font-medium">Segment</th>
                            <th scope="col" className="py-1 pr-3 font-medium">Revenue</th>
                            <th scope="col" className="py-1 pr-3 font-medium">Growth</th>
                            <th scope="col" className="py-1 font-medium">Margin</th>
                        </tr></thead>
                        <tbody className="divide-y divide-border">{data.segments.map(r => (
                            <tr key={r.name}>
                                <th scope="row" className="py-1 pr-3 font-medium text-foreground">{r.name}</th>
                                <td className="py-1 pr-3 tabular-nums">{withRupee(r.revenue) || "–"}</td>
                                <td className="py-1 pr-3 tabular-nums">{r.growth || "–"}</td>
                                <td className="py-1 tabular-nums">{r.margin || "–"}</td>
                            </tr>
                        ))}</tbody>
                    </table>
                </div>
            </div>}
            {!!data.kpis?.length && <div>
                <h4 className="font-semibold text-foreground">Operating numbers</h4>
                <dl className="mt-1 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">{data.kpis.map(k => (
                    <div key={k.name} className="flex flex-wrap justify-between gap-x-2 border-b border-border py-1">
                        <dt className="text-muted-foreground">{k.name}</dt>
                        <dd className="tabular-nums text-foreground">{withRupee(k.value)}{k.change && <span className="text-muted-foreground"> · {withRupee(k.change)}</span>}</dd>
                    </div>
                ))}</dl>
            </div>}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {data.highlights.length > 0 && <div>
                    <h4 className="font-semibold text-foreground">Highlights</h4>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-muted-foreground">{data.highlights.map(p => <li key={p}>{p}</li>)}</ul>
                </div>}
                {data.concerns.length > 0 && <div>
                    <h4 className="font-semibold text-foreground">Concerns</h4>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-muted-foreground">{data.concerns.map(p => <li key={p}>{p}</li>)}</ul>
                </div>}
            </div>
            <p className="text-xs text-muted-foreground">AI summary of the transcript; figures are as the call stated them. Check the PDF before acting on it.</p>
        </div>
    )
}

/** Earnings calls from every NSE company: upcoming schedules, recordings and transcripts with AI summaries. */
export default function Concalls() {
    const [days, setDays] = useState<number>(7)
    const [kind, setKind] = useState<Kind | null>("transcript")
    const [query, setQuery] = useState("")
    const [mineOnly, setMineOnly] = useState(false)
    const [open, setOpen] = useState<string | null>(null)
    const { data: watchlist = [] } = useWatchlist()
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["concalls", days],
        queryFn: async () => (await apiClient.get<Concall[] | null>("/market/concalls", { params: { days } })).data,
        refetchInterval: 10 * 60_000,
    })
    const watched = useMemo(() => new Set(watchlist.map(w => w.ticker)), [watchlist])
    const q = query.trim().toLowerCase()
    const rows = (data ?? []).filter(c =>
        (!kind || c.kind === kind)
        && (!mineOnly || watched.has(c.ticker))
        && (!q || c.ticker.toLowerCase().includes(q) || (c.company ?? "").toLowerCase().includes(q)))
    const counts = useMemo(() => {
        const n: Record<string, number> = {}
        for (const c of data ?? []) n[c.kind] = (n[c.kind] ?? 0) + 1
        return n
    }, [data])

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Schedules and links come from company announcements on NSE. The AI summary is written from the transcript; check the transcript before relying on a figure." title="Earnings calls" description="Schedules, recordings and transcripts from every NSE company." />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <Segmented label="Period" value={String(days)} onValueChange={v => setDays(Number(v))} items={RANGES.map(([d, label]) => ({ value: String(d), label }))} />
                <SearchInput aria-label="Search calls" value={query} onValueChange={setQuery} placeholder="Company or symbol…" className="w-full sm:w-60" />
                <Checkbox checked={mineOnly} onCheckedChange={setMineOnly} label="Watchlist only" />
            </div>
            <Chips label="Type" value={kind} onValueChange={setKind} allLabel={<>All {data && <span className="tabular-nums opacity-70">{data.length}</span>}</>}
                items={KINDS.flatMap(([k, label]) => (k ? [{ value: k, label, count: data ? counts[k] ?? 0 : undefined }] : []))} />
            <Panel id="call-list" title={data ? `${rows.length} call${rows.length === 1 ? "" : "s"}` : "Calls"}
                description={rows.length > 300 ? "Showing the newest 300. Narrow by type or search." : "Newest first"}>
            {isLoading && <PanelSkeleton rows={6} />}
            {(isError || data === null) && (
                <div className="p-4"><Notice tone="error" title="NSE announcements are unavailable right now" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>} /></div>
            )}
            {data && rows.length === 0 && <EmptyState title="No calls match">Try a longer period, another type, or clear the search.</EmptyState>}
            {data && rows.length > 0 && (
                <ul className="divide-y divide-border">
                    {rows.slice(0, 300).map((c, i) => {
                        const id = `${c.ticker}${c.filed_at}${i}`
                        return (
                            <li key={id} className="px-4 py-2.5 text-sm space-y-2">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span className="text-xs text-muted-foreground whitespace-nowrap">{time(c.filed_at)}</span>
                                    <Link to={`/research/${c.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(c.ticker)}</Link>
                                    <span className="text-xs text-muted-foreground">{c.company}</span>
                                    <Badge>{KIND_LABEL[c.kind]}</Badge>
                                    <span className="ml-auto flex items-center gap-3">
                                        {c.kind === "transcript" && c.pdf_url && (
                                            <Button variant="link" size="xs" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                                                {open === id ? "Hide summary" : "AI summary"}
                                            </Button>
                                        )}
                                        {c.pdf_url && <Button asChild variant="link" size="xs"><a href={c.pdf_url} target="_blank" rel="noreferrer">PDF</a></Button>}
                                    </span>
                                </div>
                                {c.summary && <p className="text-muted-foreground">{c.summary}</p>}
                                {open === id && <div className="border-l-2 border-primary/40 pl-3"><CallSummary ticker={c.ticker} /></div>}
                            </li>
                        )
                    })}
                </ul>
            )}
            </Panel>
        </div>
    )
}
