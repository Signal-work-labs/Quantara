import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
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

interface Filing {
    id?: number | null; ticker: string; company: string | null; category: string | null; summary: string | null; filed_at: string | null; pdf_url: string | null
    // AI summary: made on arrival for held or watched stocks, on request for others
    headline?: string | null; hook?: string | null; sentiment?: "Positive" | "Neutral" | "Negative" | null; ai_summary?: string | null
}

const SENTIMENT_TONE = { Positive: "positive", Neutral: "neutral", Negative: "negative" } as const

/** Asks for an AI summary of one filing; the saved summary replaces the row in the list. */
function SummariseButton({ id, days }: { id: number; days: number }) {
    const queryClient = useQueryClient()
    const { mutate, isPending, isError } = useMutation({
        mutationFn: async () => (await apiClient.post<Filing>(`/market/filings/${id}/summary`)).data,
        onSuccess: done => queryClient.setQueryData<Filing[] | null>(["filings", days], old => old?.map(f => (f.id === id ? done : f))),
    })
    return (
        <>
            <Button variant="link" size="xs" disabled={isPending} onClick={() => mutate()}>{isPending ? "Summarising…" : "Summarise"}</Button>
            {isError && <span role="alert" className="text-xs text-destructive">Couldn't summarise this filing</span>}
        </>
    )
}

const RANGES = [[1, "Today"], [3, "3 days"], [7, "7 days"]] as const
const time = (s: string | null) => (s ? new Date(s.replace(" ", "T")).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—")

/** Every NSE company's exchange announcements, newest first. */
export default function Filings() {
    const [days, setDays] = useState<number>(1)
    const [category, setCategory] = useState<string | null>(null)
    const [query, setQuery] = useState("")
    const [mineOnly, setMineOnly] = useState(false)
    const { data: watchlist = [] } = useWatchlist()
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["filings", days],
        queryFn: async () => (await apiClient.get<Filing[] | null>("/market/filings", { params: { days } })).data,
        refetchInterval: 120_000,
    })
    const watched = useMemo(() => new Set(watchlist.map(w => w.ticker)), [watchlist])
    const categories = useMemo(() => {
        const counts = new Map<string, number>()
        for (const f of data ?? []) if (f.category) counts.set(f.category, (counts.get(f.category) ?? 0) + 1)
        return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    }, [data])
    const q = query.trim().toLowerCase()
    const rows = (data ?? []).filter(f =>
        (!category || f.category === category)
        && (!mineOnly || watched.has(f.ticker))
        && (!q || [f.ticker, f.company, f.summary, f.headline, f.hook, f.ai_summary].some(t => (t ?? "").toLowerCase().includes(q))))

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Pulled from NSE's corporate announcements feed. Titles are the company's own; open one to read the filing." title="Filings" description="Announcements from every NSE company as they're filed. Updates every 2 minutes." />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <Segmented label="Period" value={String(days)} onValueChange={v => setDays(Number(v))} items={RANGES.map(([d, label]) => ({ value: String(d), label }))} />
                <SearchInput aria-label="Search filings" value={query} onValueChange={setQuery} placeholder="Company, symbol or text…" className="w-full sm:w-64" />
                <Checkbox checked={mineOnly} onCheckedChange={setMineOnly} label="Watchlist only" />
            </div>
            {categories.length > 0 && (
                <Chips label="Category" value={category} onValueChange={setCategory} allLabel={null} items={categories.map(([c, n]) => ({ value: c, label: c, count: n }))} />
            )}
            <Panel id="filing-list" title={data ? `${rows.length} filing${rows.length === 1 ? "" : "s"}` : "Filings"}
                description={rows.length > 300 ? `Showing the newest 300. Narrow by category or search.` : "Newest first"}>
            {isLoading && <PanelSkeleton rows={6} />}
            {(isError || data === null) && (
                <div className="p-4"><Notice tone="error" title="NSE filings are unavailable right now" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>} /></div>
            )}
            {data && rows.length === 0 && <EmptyState title="No filings match">Try a longer period, another category, or clear the search.</EmptyState>}
            {data && rows.length > 0 && (
                <ul className="divide-y divide-border">
                    {rows.slice(0, 300).map((f, i) => (
                        <li key={`${f.ticker}${f.filed_at}${i}`} className="px-4 py-2.5 text-sm space-y-1">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="text-xs text-muted-foreground whitespace-nowrap">{time(f.filed_at)}</span>
                                <Link to={`/research/${f.ticker}`} className="font-medium text-foreground hover:text-primary">{cleanTickerDisplay(f.ticker)}</Link>
                                <span className="text-xs text-muted-foreground">{f.company}</span>
                                {f.category && <Badge>{f.category}</Badge>}
                                {f.sentiment && <Badge variant={SENTIMENT_TONE[f.sentiment]} dot>{f.sentiment}</Badge>}
                                <span className="ml-auto flex items-center gap-2">
                                {f.id != null && !f.headline && f.pdf_url && <SummariseButton id={f.id} days={days} />}
                                {f.pdf_url && <Button asChild variant="link" size="xs"><a href={f.pdf_url} target="_blank" rel="noreferrer">PDF</a></Button>}
                                </span>
                            </div>
                            {f.headline ? (
                                <div className="space-y-1">
                                    <p className="font-medium text-foreground">{f.headline}</p>
                                    {f.hook && <p className="text-foreground"><span aria-hidden="true">📌 </span>{f.hook}</p>}
                                    {f.ai_summary && <p className="text-muted-foreground">{f.ai_summary}</p>}
                                    <p className="text-xs text-muted-foreground">AI summary of the filing{f.summary ? ` · Exchange subject: ${f.summary}` : ""}</p>
                                </div>
                            ) : f.summary && <p className="text-muted-foreground">{f.summary}</p>}
                        </li>
                    ))}
                </ul>
            )}
            </Panel>
        </div>
    )
}
