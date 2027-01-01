import { cloneElement, useId, useState } from "react"
import type { FormEvent, ReactElement } from "react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { isAxiosError } from "axios"
import { BookOpen, CalendarDays, Plus } from "lucide-react"
import { useAuth } from "@/context/AuthContext"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import api from "@/lib/api"

const DECISIONS = {
    researching: "Researching",
    watching: "Watching",
    conviction_changed: "Conviction changed",
    no_action: "No action",
    closed: "Closed",
} as const
type Decision = keyof typeof DECISIONS
type Snapshot = { title: string; thesis: string; decision: Decision; evidence: string; evidence_as_of: string | null; risks: string; review_on: string | null }
type Revision = Snapshot & { version: number; recorded_at: string; reason: string }
type Summary = { id: number; ticker: string | null; created_at: string; updated_at: string; title: string; decision: Decision; review_on: string | null; version: number }
type Entry = Summary & { revisions: Revision[] }

const control = "w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
const blank: Snapshot = { title: "", thesis: "", decision: "researching", evidence: "", evidence_as_of: null, risks: "", review_on: null }
const tickerPattern = /^[A-Za-z0-9&.\-^=]{1,40}$/
const today = () => {
    const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
    return ["year", "month", "day"].map(kind => parts.find(p => p.type === kind)?.value ?? "").join("-")
}
const dayLabel = (day: string) => new Date(day + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
const recordedLabel = (timestamp: string) => new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) ? timestamp : timestamp + "Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
const errorLabel = (err: unknown) => {
    if (isAxiosError(err) && err.response?.status === 409 && typeof err.response.data?.detail === "string") return err.response.data.detail
    if (isAxiosError(err) && err.response?.status === 404) return "Entry not found."
    return "Couldn't complete this action. Please try again."
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactElement<{ id?: string; "aria-describedby"?: string }> }) {
    const id = useId()
    return <div className="block min-w-0 space-y-1">
        <label htmlFor={id} className="block text-sm font-medium">{label}</label>
        {cloneElement(children, { id, "aria-describedby": hint ? id + "-hint" : undefined })}
        {hint && <span id={id + "-hint"} className="block text-xs text-muted-foreground">{hint}</span>}
    </div>
}

function Editor({ initial, symbol, revising, busy, error, onSave, onCancel }: {
    initial: Snapshot; symbol: string; revising: boolean; busy: boolean; error: unknown;
    onSave: (snapshot: Snapshot, ticker: string | null, reason: string) => void; onCancel: () => void
}) {
    const [form, setForm] = useState<Snapshot>({
        title: initial.title, thesis: initial.thesis, decision: initial.decision, evidence: initial.evidence,
        evidence_as_of: initial.evidence_as_of, risks: initial.risks, review_on: initial.review_on,
    })
    const [ticker, setTicker] = useState(symbol)
    const [reason, setReason] = useState("")
    const [validation, setValidation] = useState("")
    const set = <K extends keyof Snapshot>(key: K, value: Snapshot[K]) => setForm(prev => ({ ...prev, [key]: value }))
    function submit(event: FormEvent) {
        event.preventDefault()
        if (!form.title.trim() || !form.thesis.trim() || (revising && !reason.trim())) {
            setValidation("Enter a title, thesis and, for revisions, what changed."); return
        }
        if (Boolean(form.evidence.trim()) !== Boolean(form.evidence_as_of)) {
            setValidation("Enter both evidence notes and their as-of date, or leave both blank."); return
        }
        if (ticker.trim() && !tickerPattern.test(ticker.trim())) { setValidation("Use a valid stock symbol."); return }
        setValidation("")
        onSave(form, ticker.trim().toUpperCase() || null, reason)
    }
    return <Panel id="journal-editor" title={revising ? "Record a review" : "New research decision"} description={revising ? "Your original thesis is retained; this creates a new dated snapshot." : "Record your thinking before the outcome is known."}>
        <form onSubmit={submit} className="space-y-4 p-4">
            <div className="grid sm:grid-cols-2 gap-3">
                <Field label="Research title"><input className={control} value={form.title} onChange={e => set("title", e.target.value)} required maxLength={120} placeholder="What are you researching?" /></Field>
                <Field label="Stock symbol (optional)" hint="Connect a note to a stock without changing your watchlist."><input className={control} value={ticker} onChange={e => setTicker(e.target.value)} readOnly={revising} maxLength={40} placeholder="e.g. INFY.NS" /></Field>
            </div>
            <Field label="My thesis"><textarea className={control} rows={4} value={form.thesis} onChange={e => set("thesis", e.target.value)} required maxLength={2000} placeholder="What do I expect, and why?" /></Field>
            <div className="grid sm:grid-cols-2 gap-3">
                <Field label="My decision"><select className={control} value={form.decision} onChange={e => set("decision", e.target.value as Decision)}>{Object.entries(DECISIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
                <Field label="Review on (optional)" hint="Shown in your review queue; no external notification."><input className={control} type="date" value={form.review_on ?? ""} onChange={e => set("review_on", e.target.value || null)} /></Field>
            </div>
            <Field label="Evidence and valuation notes (optional)" hint="Include the source, filing or report and your observed values or references. Notes are not automatically verified or fetched."><textarea className={control} rows={4} value={form.evidence} onChange={e => set("evidence", e.target.value)} maxLength={2000} placeholder="Source / metric / valuation / citation" /></Field>
            <Field label="Evidence as of"><input className={control} type="date" value={form.evidence_as_of ?? ""} max={today()} onChange={e => set("evidence_as_of", e.target.value || null)} /></Field>
            <Field label="Risks and assumptions"><textarea className={control} rows={3} value={form.risks} onChange={e => set("risks", e.target.value)} maxLength={2000} placeholder="What could invalidate the thesis?" /></Field>
            {revising && <Field label="What changed and why?"><textarea className={control} rows={3} value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} required placeholder="New evidence, change of conviction, or why your view stayed the same" /></Field>}
            {(validation || error != null) && <p role="alert" className="text-sm text-q-risk-high">{validation || errorLabel(error)}</p>}
            <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy}>{busy ? "Saving…" : revising ? "Save new snapshot" : "Save decision"}</Button>
                <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
            </div>
        </form>
    </Panel>
}

function SnapshotView({ revision, title }: { revision: Revision; title: string }) {
    return <article className="min-w-0 rounded-lg border border-border p-4 space-y-4">
        <div className="flex flex-wrap justify-between items-start gap-2">
            <div className="min-w-0"><h3 className="font-semibold text-sm">{title}</h3><p className="text-xs text-muted-foreground">Snapshot {revision.version} · {recordedLabel(revision.recorded_at)}</p></div>
            <span className="rounded-md bg-muted px-2 py-1 text-xs">{DECISIONS[revision.decision]}</span>
        </div>
        {[
            ["Title", revision.title], ["Thesis", revision.thesis],
            ["Evidence", revision.evidence],
            ["Evidence as of", revision.evidence_as_of ? dayLabel(revision.evidence_as_of) : ""],
            ["Risks and assumptions", revision.risks], ["Review on", revision.review_on ? dayLabel(revision.review_on) : ""],
            ["What changed", revision.reason],
        ].map(([label, text]) => <div key={label}><p className="text-xs font-semibold text-muted-foreground">{label}</p><p className="whitespace-pre-wrap break-words text-sm mt-1">{text || "Not recorded"}</p></div>)}
    </article>
}

function ReviewDetail({ entry, onRefresh }: { entry: Entry; onRefresh: () => void }) {
    const [editing, setEditing] = useState(false)
    const [compare, setCompare] = useState(entry.version)
    const [confirmDelete, setConfirmDelete] = useState(false)
    const navigate = useNavigate()
    const revise = useMutation({
        mutationFn: (data: Snapshot & { expected_version: number; reason: string }) => api.post<Entry>(`/journal/${entry.id}/revisions`, data),
        onSuccess: () => { setEditing(false); onRefresh() },
    })
    const remove = useMutation({
        mutationFn: () => api.delete(`/journal/${entry.id}`, { params: { expected_version: entry.version } }),
        onSuccess: () => { navigate("/journal"); onRefresh() },
    })
    const latest = entry.revisions[entry.revisions.length - 1]
    if (editing) return <Editor initial={latest} symbol={entry.ticker ?? ""} revising busy={revise.isPending} error={revise.error} onSave={(data, _, reason) => revise.mutate({ ...data, expected_version: entry.version, reason })} onCancel={() => setEditing(false)} />
    return <Panel id="journal-detail" title={entry.title} description={entry.ticker ? `${entry.ticker} · ${entry.version} dated snapshot${entry.version === 1 ? "" : "s"}` : `${entry.version} dated snapshot${entry.version === 1 ? "" : "s"}`}>
        <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => { revise.reset(); setEditing(true) }}>Record a review</Button>
                {entry.ticker && <Button asChild variant="outline"><Link to={`/research/${encodeURIComponent(entry.ticker)}`}>Stock research</Link></Button>}
                <Button variant="ghost" onClick={() => setConfirmDelete(true)}>Delete entry</Button>
            </div>
            {confirmDelete && <div className="rounded-md border border-border p-3 space-y-2">
                <p className="text-sm">Delete this entry and its entire snapshot history permanently? Export your account data first if you want to keep a copy.</p>
                <div className="flex flex-wrap gap-2"><Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>Confirm deletion</Button><Button variant="outline" disabled={remove.isPending} onClick={() => { setConfirmDelete(false); remove.reset() }}>Cancel</Button></div>
                {remove.isError && <p className="text-sm text-q-risk-high" role="alert">{errorLabel(remove.error)}</p>}
            </div>}
            {entry.version > 1 && <Field label="Compare the original with"><select className={control} value={compare} onChange={e => setCompare(Number(e.target.value))}>{entry.revisions.slice(1).map(r => <option key={r.version} value={r.version}>Snapshot {r.version} · {recordedLabel(r.recorded_at)}{r.version === entry.version ? " (latest)" : ""}</option>)}</select></Field>}
            <div className={`grid gap-3 ${entry.version > 1 ? "xl:grid-cols-2" : ""}`}>
                <SnapshotView revision={entry.revisions[0]} title="Original thesis" />
                {entry.version > 1 && <SnapshotView revision={entry.revisions.find(r => r.version === compare) ?? latest} title={compare === entry.version ? "Latest review" : "Selected review"} />}
            </div>
        </div>
    </Panel>
}

export default function ResearchJournal() {
    const { user } = useAuth()
    const navigate = useNavigate()
    const { entryId } = useParams()
    const [params] = useSearchParams()
    const symbol = (params.get("ticker") ?? "").toUpperCase()
    const seed = tickerPattern.test(symbol) ? symbol : ""
    const creating = params.get("new") === "1"
    const queryClient = useQueryClient()
    const queryKey = ["researchJournal", user?.id]
    const demo = user?.is_demo
    const list = useQuery({ queryKey, queryFn: async () => (await api.get<Summary[]>("/journal/")).data, enabled: !!user && !demo })
    const detail = useQuery({
        queryKey: [...queryKey, entryId], enabled: !!user && !demo && !!entryId && /^\d+$/.test(entryId),
        queryFn: async () => (await api.get<Entry>(`/journal/${entryId}`)).data,
    })
    const refresh = () => { void queryClient.invalidateQueries({ queryKey }) }
    const create = useMutation({
        mutationFn: (body: Snapshot & { ticker: string | null }) => api.post<Entry>("/journal/", body),
        onSuccess: ({ data }) => { navigate(`/journal/${data.id}`); refresh() },
    })
    const entries = list.data ?? []
    const sorted = [...entries].sort((a, b) => {
        const due = (d: Summary) => d.decision !== "closed" && d.review_on != null && d.review_on <= today()
        return Number(due(b)) - Number(due(a)) || b.updated_at.localeCompare(a.updated_at)
    })
    const dueCount = entries.filter(x => x.decision !== "closed" && x.review_on && x.review_on <= today()).length
    return <div className="p-4 md:p-6 space-y-5 max-w-[1400px] mx-auto">
        <PageHeader title="Research journal" description="Capture a decision with dated evidence, then revisit your original reasoning. Private notes, not recommendations." actions={!demo && <Button onClick={() => { create.reset(); navigate("/journal?new=1") }}><Plus className="size-4 mr-1" />New decision</Button>} />
        {demo ? <Panel id="journal-demo" title="Your private writing space"><PanelMessage>Sign in to a personal account to use the research journal. The shared demo does not store personal notes.</PanelMessage></Panel> :
            <>
                <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border bg-card p-3 sm:p-4"><BookOpen className="size-4 text-muted-foreground" /><p className="text-2xl font-semibold mt-1">{list.isSuccess ? entries.length : "—"}</p><p className="text-sm text-muted-foreground">Research decisions</p></div>
                    <div className="rounded-xl border border-border bg-card p-3 sm:p-4"><CalendarDays className="size-4 text-muted-foreground" /><p className="text-2xl font-semibold mt-1">{list.isSuccess ? dueCount : "—"}</p><p className="text-sm text-muted-foreground">Due for review</p></div>
                </div>
                <div className="grid gap-4 lg:grid-cols-[minmax(240px,1fr)_minmax(0,2fr)] items-start">
                    <Panel id="journal-list" title="My decisions" description="Due reviews first, then most recently updated." className={entryId || creating ? "hidden lg:block" : ""}>
                        {list.isLoading ? <PanelSkeleton /> : list.isError ? <PanelMessage alert onRetry={() => void list.refetch()}>Couldn't load the journal.</PanelMessage> :
                            sorted.length === 0 ? <PanelMessage>No decisions recorded yet.</PanelMessage> :
                                <div className="p-2 space-y-1">{sorted.map(entry => <Link key={entry.id} to={`/journal/${entry.id}`} aria-current={entryId === String(entry.id) && !creating ? "page" : undefined} className={`block rounded-md border p-3 hover:bg-muted ${entryId === String(entry.id) && !creating ? "border-primary bg-muted" : "border-transparent"}`}>
                                    <div className="font-medium text-sm break-words">{entry.title}</div>
                                    <div className="text-xs text-muted-foreground mt-1 break-words">{entry.ticker ? entry.ticker + " · " : ""}{DECISIONS[entry.decision]}</div>
                                    <div className="text-xs mt-1">{entry.review_on && entry.decision !== "closed" ? (entry.review_on <= today() ? "Review due · " : "Review on · ") + dayLabel(entry.review_on) : `Updated ${recordedLabel(entry.updated_at)}`}</div>
                                </Link>)}</div>}
                    </Panel>
                    <div className="min-w-0 space-y-3">
                    {(entryId || creating) && <Link to="/journal" className="lg:hidden inline-block text-sm font-medium text-primary">← Back to decisions</Link>}
                    {creating ? <Editor key={seed} initial={blank} symbol={seed} revising={false} busy={create.isPending} error={create.error} onSave={(data, ticker) => create.mutate({ ...data, ticker })} onCancel={() => navigate("/journal")} /> :
                        entryId ? detail.isLoading ? <Panel id="journal-loading" title="Loading decision"><PanelSkeleton /></Panel> :
                            detail.data ? <ReviewDetail key={`${entryId}-${detail.data.version}`} entry={detail.data} onRefresh={refresh} /> :
                                <Panel id="journal-missing" title="Decision unavailable"><PanelMessage alert onRetry={() => void detail.refetch()}>{errorLabel(detail.error)}</PanelMessage></Panel> :
                            <Panel id="journal-welcome" title="A record of what you thought"><div className="p-4 space-y-3 max-w-xl"><p className="text-sm text-muted-foreground">Pick an existing decision to review its history. Or start a new one, with the assumptions and sources that support your thinking today.</p><Button onClick={() => navigate("/journal?new=1")} variant="outline">Create a decision</Button></div></Panel>}
                    </div>
                </div>
                <p className="text-xs text-muted-foreground">Your notes aren't sent to market-data or AI services. <Link to="/account" className="text-primary underline">Account data export</Link> includes all snapshots. Review dates are reminders here, not trade signals.</p>
            </>}
    </div>
}
