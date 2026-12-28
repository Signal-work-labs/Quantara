import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Pencil, Play, Plus, RefreshCw, Trash2, Wallet, X } from "lucide-react"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Button, FileButton } from "@/components/ui/button"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { Field, Input, InputGroup } from "@/components/ui/field"
import { StackedBar } from "@/components/ui/meter"
import { timeAgo } from "@/lib/utils"
import { cleanTickerDisplay, getCurrencySymbol } from "@/lib/currency"
import { apiErrorDetail } from "@/lib/api"
import { fileAsCsv, parseHoldingsCsv } from "@/lib/holdingsCsv"
import PortfolioTotals from "@/components/PortfolioTotals"
import ValueHistoryCard from "@/components/ValueHistoryCard"
import BalanceCheck from "@/components/BalanceCheck"
import DividendIncome from "@/components/DividendIncome"
import DirectPlanSavings from "@/components/DirectPlanSavings"
import LaggardReview from "@/components/LaggardReview"
import OtherAssets from "@/components/OtherAssets"
import { sumTotals } from "@/lib/money"
import {
    importCas,
    matchFunds,
    useDeletePortfolio,
    usePortfolios,
    usePortfolioUpdates,
    useSavePortfolio,
    type CurrencyTotals,
    type Portfolio,
    type PortfolioFund,
} from "@/hooks/usePortfolios"

interface DraftRow {
    key: string
    ticker: string
    weight: string // percent, as typed
    shares: string
    cost: string // average cost per share
}

interface Draft {
    id?: number
    name: string
    description: string
    initialInvestment: string
    rows: DraftRow[]
    funds: PortfolioFund[] // from an import; valued at NAV, not part of the weights
}

const SEGMENT_COLORS = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5", "bg-chart-6"]

let rowSeq = 0
const newRow = (ticker = "", weight = "", shares = "", cost = ""): DraftRow => ({ key: `row-${rowSeq++}`, ticker, weight, shares, cost })

const emptyDraft = (): Draft => ({ name: "", description: "", initialInvestment: "100000", rows: [newRow()], funds: [] })

const toDraft = (p: Portfolio): Draft => ({
    id: p.id,
    name: p.name,
    description: p.description ?? "",
    initialInvestment: String(p.initial_investment),
    rows: p.positions.map(pos => newRow(
        pos.ticker,
        String(Math.round(pos.weight * 1000) / 10),
        pos.shares ? String(pos.shares) : "",
        pos.cost_basis ? String(pos.cost_basis) : "",
    )).concat(p.positions.length ? [] : [newRow()]),
    funds: p.funds ?? [],
})

const portfolioCurrency = (p: Portfolio) =>
    p.funds?.length ? "₹" : getCurrencySymbol(p.positions.find(pos => /\.(NS|BO)$/i.test(pos.ticker))?.ticker)

const ISIN_OF_FUND_HOUSE = /^INF[A-Z0-9]{8}\d$/ // mutual funds and ETFs; an ETF's resolves to its listing instead

/** Returns an error message, or null when the draft can be saved. */
function validate(draft: Draft): string | null {
    if (!draft.name.trim()) return "Give the portfolio a name."
    if (!(Number(draft.initialInvestment) > 0)) return "Initial investment must be greater than 0."
    const rows = draft.rows.filter(r => r.ticker.trim())
    if (rows.length === 0) return draft.funds.length ? null : "Add at least one holding."
    const tickers = rows.map(r => r.ticker.trim().toUpperCase())
    if (new Set(tickers).size !== tickers.length) return "Each ticker can appear only once."
    if (rows.some(r => Number(r.shares) < 0 || Number(r.cost) < 0)) return "Shares and cost can't be negative."
    if (!rows.some(r => r.weight.trim())) {
        // No weights: the server weights by market value, which needs a share count everywhere
        return rows.every(r => Number(r.shares) > 0) ? null : "Enter weights, or a share count for every holding."
    }
    if (rows.some(r => !(Number(r.weight) > 0))) return "Every holding needs a weight above 0%."
    const total = rows.reduce((sum, r) => sum + Number(r.weight), 0)
    if (Math.abs(total - 100) > 0.5) return `Weights add up to ${total.toFixed(1)}%; they must total 100%.`
    return null
}

function PortfolioEditor({ initial, onClose }: { initial: Draft; onClose: () => void }) {
    const [draft, setDraft] = useState<Draft>(initial)
    const [error, setError] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const [casPassword, setCasPassword] = useState("")
    const [casBusy, setCasBusy] = useState(false)
    const save = useSavePortfolio()

    // Funds from a consolidated account statement replace the draft's funds and keep its stocks, like a fund file
    const importCasFile = async (file: File) => {
        setError(null)
        setNotice(null)
        setCasBusy(true)
        try {
            const { funds, skipped } = await importCas(file, casPassword)
            if (funds.length === 0) {
                setError("No funds found in that statement." + (skipped.length ? ` Skipped: ${skipped.join("; ")}` : ""))
                return
            }
            setDraft(d => {
                const invested = d.rows.reduce((sum, r) => sum + (Number(r.shares) || 0) * (Number(r.cost) || 0), 0)
                    + funds.reduce((sum, f) => sum + f.units * f.cost_basis, 0)
                return { ...d, name: d.name || "My holdings", funds, initialInvestment: invested > 0 ? String(Math.round(invested)) : d.initialInvestment }
            })
            setCasPassword("")
            setNotice(`Imported ${funds.length} mutual fund${funds.length === 1 ? "" : "s"} from your statement. Check them, then save.` +
                (skipped.length ? ` Skipped ${skipped.length}: ${skipped.join("; ")}.` : ""))
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't read that statement.")
        } finally {
            setCasBusy(false)
        }
    }

    const importCsv = async (file: File) => {
        setError(null)
        setNotice(null)
        try {
            const { holdings, skipped } = parseHoldingsCsv(await fileAsCsv(file))
            // Rows with only a name, or a fund house's ISIN, may be mutual funds: ask the server which scheme each is
            const maybeFunds = holdings.filter(h => !h.ticker || ISIN_OF_FUND_HOUSE.test(h.ticker))
            const matches = maybeFunds.length
                ? await matchFunds(maybeFunds.map(h => ({ isin: h.ticker || null, name: h.name })))
                : []
            const funds: PortfolioFund[] = []
            const fundRows = new Set<typeof holdings[number]>()
            maybeFunds.forEach((h, i) => {
                const m = matches[i]
                if (m && !funds.some(f => f.scheme_code === m.scheme_code)) {
                    funds.push({ scheme_code: m.scheme_code, name: m.name, units: h.shares, cost_basis: h.cost })
                    fundRows.add(h)
                } else if (!h.ticker) {
                    skipped.push(`${h.name}: not a ticker symbol or a mutual fund we could match`)
                    fundRows.add(h)
                }
            })
            const stocks = holdings.filter(h => !fundRows.has(h))
            if (stocks.length === 0 && funds.length === 0) {
                setError("No holdings found in that file." + (skipped.length ? ` Skipped: ${skipped.join("; ")}` : ""))
                return
            }
            // Weights left blank: the server weights by market value from the share counts. A file of only
            // stocks or only funds replaces that kind and keeps the other, so both files can go in one portfolio
            setDraft(d => {
                const rows = stocks.length ? stocks.map(h => newRow(h.ticker, "", String(h.shares), h.cost ? String(h.cost) : "")) : d.rows
                const kept = funds.length ? funds : d.funds
                const invested = rows.reduce((sum, r) => sum + (Number(r.shares) || 0) * (Number(r.cost) || 0), 0)
                    + kept.reduce((sum, f) => sum + f.units * f.cost_basis, 0)
                return {
                    ...d,
                    name: d.name || "My holdings",
                    initialInvestment: invested > 0 ? String(Math.round(invested)) : d.initialInvestment,
                    rows,
                    funds: kept,
                }
            })
            const parts = [
                stocks.length && `${stocks.length} holding${stocks.length === 1 ? "" : "s"}`,
                funds.length && `${funds.length} mutual fund${funds.length === 1 ? "" : "s"}`,
            ].filter(Boolean)
            setNotice(
                `Imported ${parts.join(" and ")}. Check them, then save.` +
                (skipped.length ? ` Skipped ${skipped.length}: ${skipped.join("; ")}.` : ""),
            )
        } catch (err) {
            setError(apiErrorDetail(err) ?? (err instanceof Error ? err.message : "Couldn't read that file."))
        }
    }

    const total = draft.rows.reduce((sum, r) => sum + (Number(r.weight) || 0), 0)
    const updateRow = (key: string, patch: Partial<DraftRow>) =>
        setDraft(d => ({ ...d, rows: d.rows.map(r => (r.key === key ? { ...r, ...patch } : r)) }))

    const normalize = () => {
        if (total <= 0) return
        setDraft(d => ({
            ...d,
            rows: d.rows.map(r => ({ ...r, weight: String(Math.round(((Number(r.weight) || 0) / total) * 1000) / 10) })),
        }))
    }

    const handleSave = async () => {
        const problem = validate(draft)
        if (problem) {
            setError(problem)
            return
        }
        setError(null)
        const rows = draft.rows.filter(r => r.ticker.trim())
        const sum = rows.reduce((s, r) => s + (Number(r.weight) || 0), 0)
        try {
            await save.mutateAsync({
                id: draft.id,
                name: draft.name.trim(),
                description: draft.description.trim() || null,
                initial_investment: Number(draft.initialInvestment),
                // Rescale so rounding in the inputs still sums to exactly 1
                positions: rows.map(r => ({
                    ticker: r.ticker.trim().toUpperCase(),
                    weight: sum > 0 ? Number(r.weight) / sum : 0,
                    shares: Number(r.shares) || 0,
                    cost_basis: Number(r.cost) || 0,
                })),
                funds: draft.funds.map(({ scheme_code, units, cost_basis }) => ({ scheme_code, units, cost_basis })),
            })
            onClose()
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Could not save the portfolio. Please try again.")
        }
    }


    return (
        <Panel id="portfolio-editor" title={draft.id ? "Edit portfolio" : "New portfolio"}
            action={<Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close editor"><X aria-hidden="true" /></Button>}>
            <div className="p-4 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Name">
                        <Input value={draft.name} maxLength={100} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder="Core growth" />
                    </Field>
                    <Field label="Amount invested">
                        <Input type="number" inputMode="decimal" min={1} value={draft.initialInvestment} onChange={e => setDraft(d => ({ ...d, initialInvestment: e.target.value }))} />
                    </Field>
                </div>
                <Field label="Description" hint="optional">
                    <Input value={draft.description} onChange={e => setDraft(d => ({ ...d, description: e.target.value }))} />
                </Field>

                <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-foreground">Holdings</span>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                            <Badge variant={Math.abs(total - 100) <= 0.5 ? "positive" : "warning"}>Weights total {total.toFixed(1)}%</Badge>
                            <Button variant="ghost" size="xs" onClick={normalize}><RefreshCw aria-hidden="true" />Scale to 100%</Button>
                            <FileButton size="xs" accept=".csv,.xlsx,.xls,text/csv" inputLabel="Import holdings CSV" label="Import file" onFiles={files => void importCsv(files[0])} />
                        </div>
                    </div>
                    <div className="flex flex-wrap items-end gap-2 rounded-lg border border-dashed border-border p-3">
                        <div className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground">
                            <p className="font-medium text-foreground">All your mutual funds from one statement</p>
                            Request a consolidated account statement (CAS) from CAMS or KFintech; it lists funds from every platform.
                            The file and password are only read, never stored.
                        </div>
                        <Input type="password" autoComplete="off" aria-label="CAS password" placeholder="CAS password" className="h-8 w-40"
                            value={casPassword} onChange={e => setCasPassword(e.target.value)} />
                        <FileButton size="xs" accept="application/pdf,.pdf" inputLabel="CAS statement PDF" label="Import CAS"
                            disabled={!casPassword} loading={casBusy} onFiles={files => void importCasFile(files[0])} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                        Weights drive the simulator. Add shares and average cost to track value and gain or loss, or leave
                        weights blank to weight by market value.
                    </p>
                    {draft.rows.map(row => (
                        <div key={row.key} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                            <Input className="min-w-0 basis-full uppercase sm:basis-auto sm:flex-1" placeholder="Ticker (e.g. AAPL, TCS.NS)"
                                aria-label="Ticker" value={row.ticker} onChange={e => updateRow(row.key, { ticker: e.target.value })} />
                            <InputGroup className="min-w-0 flex-1 sm:w-24 sm:flex-none sm:shrink-0" suffix="%" type="number" inputMode="decimal" min={0} max={100} step={0.1}
                                aria-label={`Weight for ${row.ticker || "holding"}`} value={row.weight} onChange={e => updateRow(row.key, { weight: e.target.value })} />
                            <Input className="min-w-0 flex-1 sm:w-24 sm:flex-none sm:shrink-0" type="number" inputMode="decimal" min={0} step="any" placeholder="Shares"
                                aria-label={`Shares of ${row.ticker || "holding"}`} value={row.shares} onChange={e => updateRow(row.key, { shares: e.target.value })} />
                            <Input className="min-w-0 flex-1 sm:w-28 sm:flex-none sm:shrink-0" type="number" inputMode="decimal" min={0} step="any" placeholder="Avg cost"
                                aria-label={`Average cost of ${row.ticker || "holding"}`} value={row.cost} onChange={e => updateRow(row.key, { cost: e.target.value })} />
                            <Button variant="ghost" size="icon-sm" aria-label="Remove holding" disabled={draft.rows.length <= 1} className="shrink-0 hover:text-q-risk-high"
                                onClick={() => setDraft(d => ({ ...d, rows: d.rows.filter(r => r.key !== row.key) }))}>
                                <Trash2 aria-hidden="true" />
                            </Button>
                        </div>
                    ))}
                    <Button variant="outline" size="sm" onClick={() => setDraft(d => ({ ...d, rows: [...d.rows, newRow()] }))}>
                        <Plus aria-hidden="true" />Add holding
                    </Button>
                </div>

                {draft.funds.length > 0 && (
                    <div className="space-y-2">
                        <span className="text-sm font-medium text-foreground">Mutual funds</span>
                        <p className="text-xs text-muted-foreground">
                            Valued at the latest NAV. They count in value and gain or loss, not in the simulator. Import a fund file again to change them.
                        </p>
                        <ul className="space-y-1">
                            {draft.funds.map(f => (
                                <li key={f.scheme_code} className="flex items-center gap-2 text-sm border border-border rounded-md px-3 py-2">
                                    <span className="flex-1 text-foreground">{f.name}</span>
                                    <span className="tabular-nums text-muted-foreground">
                                        {f.units.toLocaleString()} units{f.cost_basis ? ` @ ₹${f.cost_basis.toLocaleString("en-IN")}` : ""}
                                    </span>
                                    <Button variant="ghost" size="icon-sm" aria-label={`Remove ${f.name}`} className="hover:text-q-risk-high"
                                        onClick={() => setDraft(d => ({ ...d, funds: d.funds.filter(x => x.scheme_code !== f.scheme_code) }))}>
                                        <Trash2 aria-hidden="true" />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
                {error && <Notice tone="error">{error}</Notice>}

                <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button onClick={handleSave} loading={save.isPending}>Save portfolio</Button>
                </div>
            </div>
        </Panel>
    )
}

function PortfolioCard({ portfolio, totals, onEdit }: { portfolio: Portfolio; totals?: CurrencyTotals[]; onEdit: () => void }) {
    const navigate = useNavigate()
    const remove = useDeletePortfolio()
    const [confirming, setConfirming] = useState(false)
    const sym = portfolioCurrency(portfolio)
    const holdingsCount = `${portfolio.positions.length} holding${portfolio.positions.length === 1 ? "" : "s"}` +
        (portfolio.funds?.length ? ` and ${portfolio.funds.length} fund${portfolio.funds.length === 1 ? "" : "s"}` : "")

    return (
        <Panel id={`portfolio-${portfolio.id}`} title={portfolio.name} className="flex flex-col"
            description={portfolio.description || `Updated ${timeAgo(portfolio.updated_at)}`}>
            <div className="p-4 space-y-3 flex-1 flex flex-col">
                {totals && totals.length > 0 ? (
                    <>
                        <PortfolioTotals totals={totals} />
                        <p className="text-xs text-muted-foreground">{holdingsCount}</p>
                    </>
                ) : (
                    // No share counts (weights only): nothing to value, so show what was put in
                    <div className="flex items-baseline justify-between">
                        <span className="text-lg font-semibold tabular-nums text-foreground">
                            {sym}{portfolio.initial_investment.toLocaleString(sym === "₹" ? "en-IN" : "en-US")}
                            <span className="ml-1.5 font-sans text-xs font-normal text-muted-foreground">invested</span>
                        </span>
                        <span className="text-xs text-muted-foreground">{holdingsCount}</span>
                    </div>
                )}

                {portfolio.positions.length > 0 && (
                    <>
                        <StackedBar label="Weights" segments={portfolio.positions.map((pos, i) => ({
                            label: cleanTickerDisplay(pos.ticker), pct: pos.weight * 100, className: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
                        }))} />
                    </>
                )}

                <div className="flex items-center gap-2 pt-3 mt-auto border-t border-border">
                    <Button size="sm" variant="outline" onClick={() => navigate(`/portfolios/${portfolio.id}`)} className="gap-1.5">
                        <Wallet className="size-4" /> Holdings
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => navigate(`/simulation?portfolio=${portfolio.id}`)} className="gap-1.5">
                        <Play className="size-4" /> Simulate
                    </Button>
                    <Button size="sm" variant="ghost" onClick={onEdit} className="gap-1.5">
                        <Pencil className="size-4" /> Edit
                    </Button>
                    <div className="ml-auto">
                        {confirming ? (
                            <span className="flex items-center gap-2 text-sm">
                                Delete?
                                <Button variant="destructive" size="xs" loading={remove.isPending} onClick={() => remove.mutate(portfolio.id)}>Yes</Button>
                                <Button variant="ghost" size="xs" onClick={() => setConfirming(false)}>No</Button>
                            </span>
                        ) : (
                            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`Delete ${portfolio.name}`}
                                className="text-muted-foreground hover:text-q-risk-high">
                                <Trash2 className="size-4" />
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </Panel>
    )
}

export default function Portfolios() {
    const { data: portfolios = [], isLoading, isError, refetch } = usePortfolios()
    const { data: values } = usePortfolioUpdates()  // the dashboard's query: value, today and gain or loss per portfolio
    const totalsOf = (id: number) => values?.find(v => v.portfolio_id === id)?.performance.totals
    const valued = (values ?? []).filter(v => v.performance.totals.length > 0)
    const [editing, setEditing] = useState<Draft | null>(null)
    const newButton = <Button onClick={() => setEditing(emptyDraft())} ><Plus aria-hidden="true" />New portfolio</Button>

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Only holdings with a share count are valued. Import a broker file to fill them in, or type them yourself."
                title="Portfolios"
                description="Your holdings, from a broker file or typed in."
                actions={!editing && newButton}
            />

            {editing && <PortfolioEditor key={editing.id ?? "new"} initial={editing} onClose={() => setEditing(null)} />}

            {valued.length > 1 && (
                <Panel id="all-portfolios" info="Holdings in more than one portfolio are added together." title={`All ${valued.length} portfolios together`} description="Every holding you've given a share count, at the latest prices">
                    <div className="p-4"><PortfolioTotals totals={sumTotals(valued.map(v => v.performance.totals))} size="lg" /></div>
                </Panel>
            )}
            {valued.length > 1 && <ValueHistoryCard />}

            {isLoading ? <Panel id="portfolio-list" title="Portfolios"><PanelSkeleton /></Panel>
                : isError ? <Notice tone="error" onRetry={() => void refetch()}>Couldn't load portfolios.</Notice>
                : portfolios.length === 0 && !editing ? (
                    <Panel id="portfolio-list" title="Portfolios">
                        <EmptyState icon={Wallet} title="No portfolios yet" action={newButton}>
                            Create one here (you can import your broker's holdings file), or build an allocation in Simulation and save it.
                        </EmptyState>
                    </Panel>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                        {portfolios.map(p => <PortfolioCard key={p.id} portfolio={p} totals={totalsOf(p.id)} onEdit={() => setEditing(toDraft(p))} />)}
                    </div>
                )}

            {valued.length > 1 && <BalanceCheck id="all" />}
            {valued.length > 0 && <DividendIncome />}
            {valued.length > 0 && <LaggardReview />}
            {valued.length > 0 && <DirectPlanSavings />}
            <OtherAssets />
        </div>
    )
}
