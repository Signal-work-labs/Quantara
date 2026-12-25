import { useState } from "react"
import FundGains from "@/components/FundGains"
import PageHeader from "@/components/PageHeader"
import Panel from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { FileButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import apiClient, { apiErrorDetail } from "@/lib/api"
import { fileAsCsv } from "@/lib/holdingsCsv"
import { parseTradebookCsv, type TradeRow } from "@/lib/tradebookCsv"

interface Plan {
    financial_year: string
    realized_short_term: number
    realized_long_term: number
    tax_so_far: number
    exemption_left: number
    tax_free_harvest: { symbol: string; bought: string; quantity: number; gain: number }[]
    tax_free_total: number
    tax_free_future_saving: number
    loss_harvest: { symbol: string; bought: string; quantity: number; loss: number; long_term: boolean }[]
    loss_harvest_saving: number
    turning_long_term: { symbol: string; bought: string; quantity: number; gain: number; long_term_from: string; tax_if_sold_now: number }[]
    lots: unknown[]
    warnings: string[]
    no_price: string[]
}

const inr = (n: number) => `${n < 0 ? "−" : ""}₹${Math.abs(Math.round(n)).toLocaleString("en-IN")}`
const ticker = (s: string) => s.replace(/\.(NS|BO)$/, "")

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <Panel id={`tax-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} info="Lots are matched first in, first out. Booking a gain and buying back resets your cost higher, cutting tax later." title={title}>
            <div className="p-4 space-y-3 text-sm overflow-x-auto">{children}</div>
        </Panel>
    )
}

export default function TaxHarvest() {
    const [plan, setPlan] = useState<Plan | null>(null)
    const [skipped, setSkipped] = useState<string[]>([])
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)

    const load = async (files: FileList) => {
        setError(null)
        setBusy(true)
        try {
            const trades: TradeRow[] = []
            const notes: string[] = []
            for (const file of Array.from(files)) {
                try {
                    const parsed = parseTradebookCsv(await fileAsCsv(file))
                    trades.push(...parsed.trades)
                    notes.push(...parsed.skipped.map(s => `${file.name}, ${s}`))
                } catch (err) {
                    notes.push(`${file.name}: ${err instanceof Error ? err.message : "unreadable"}`)
                }
            }
            setSkipped(notes)
            if (trades.length === 0) {
                setPlan(null)
                setError("No trades found in the chosen files.")
                return
            }
            setPlan((await apiClient.post<Plan>("/tax/harvest", { trades })).data)
        } catch (err) {
            setPlan(null)
            setError(apiErrorDetail(err) ?? "Couldn't work out the plan. Please try again.")
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Equity held over a year is long-term: gains above ₹1.25 lakh a year are taxed at 12.5%. Under a year is short-term, taxed at 20%. 4% cess is added to both." title="Tax harvesting"
                description="Upload your tradebook (in Zerodha: Console, then Reports, then Tradebook, equity segment, downloaded as Excel or CSV). Pick files covering every buy of the shares you still hold. Trades are used for this answer only and aren't saved." />

            <FileButton variant="default" size="default" accept=".csv,.xlsx,.xls,text/csv" multiple inputLabel="Tradebook CSV files"
                label={busy ? "Working…" : "Choose tradebook files"} loading={busy} onFiles={files => void load(files)} />

            {error && <Notice tone="error" className="max-w-3xl">{error}</Notice>}

            {plan && (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 max-w-6xl">
                    <Section title={`This financial year (FY ${plan.financial_year}) so far`}>
                        <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
                            <dt className="text-muted-foreground">Short-term gains realised</dt><dd className="tabular-nums text-right">{inr(plan.realized_short_term)}</dd>
                            <dt className="text-muted-foreground">Long-term gains realised</dt><dd className="tabular-nums text-right">{inr(plan.realized_long_term)}</dd>
                            <dt className="text-muted-foreground">Tax on them</dt><dd className="tabular-nums text-right">{inr(plan.tax_so_far)}</dd>
                            <dt className="text-muted-foreground">Tax-free long-term allowance left</dt><dd className="tabular-nums text-right">{inr(plan.exemption_left)}</dd>
                        </dl>
                        <p className="text-xs text-muted-foreground">Only covers trades in these files. Gains elsewhere (another broker, mutual funds) share the same ₹1.25 lakh allowance.</p>
                    </Section>

                    <Section title="1. Book tax-free gains">
                        {plan.tax_free_harvest.length ? (
                            <>
                                <p>
                                    Sell these and buy them back the next trading day to realise <b>{inr(plan.tax_free_total)}</b> of long-term
                                    gains tax-free. Your cost rises by that much, so you pay up to <b>{inr(plan.tax_free_future_saving)}</b> less
                                    tax when you finally sell.
                                </p>
                                <Table className="-mx-4 w-[calc(100%+2rem)]"><THead><tr><Th>Stock</Th><Th>Bought</Th><Th numeric>Sell</Th><Th numeric>Gain</Th></tr></THead>
                                    <TBody>{plan.tax_free_harvest.map(x => (
                                        <Tr key={x.symbol + x.bought}><Td rowHeader>{ticker(x.symbol)}</Td><Td className="tabular-nums">{x.bought}</Td><Td numeric>{x.quantity}</Td><Td numeric>{inr(x.gain)}</Td></Tr>
                                    ))}</TBody></Table>
                                <p className="text-xs text-muted-foreground">Sell by the last trading days of March so it settles in this financial year. The bought-back shares start a new 12-month clock.</p>
                            </>
                        ) : <p className="text-muted-foreground">{plan.exemption_left > 0 ? "No holding has a long-term gain to book." : "This year's allowance is already used."}</p>}
                    </Section>

                    <Section title="2. Use losses to cut this year's tax">
                        {plan.loss_harvest.length ? (
                            <>
                                <p>
                                    {plan.loss_harvest_saving > 0
                                        ? <>Selling these losing lots would cut this year's tax by <b>{inr(plan.loss_harvest_saving)}</b>.</>
                                        : <>These lots are at a loss, but there's no taxable gain this year for them to offset. A loss you book can be carried forward 8 years if you file your return on time.</>}
                                </p>
                                <Table className="-mx-4 w-[calc(100%+2rem)]"><THead><tr><Th>Stock</Th><Th>Bought</Th><Th numeric>Shares</Th><Th numeric>Loss</Th><Th>Term</Th></tr></THead>
                                    <TBody>{plan.loss_harvest.map(x => (
                                        <Tr key={x.symbol + x.bought}><Td rowHeader>{ticker(x.symbol)}</Td><Td className="tabular-nums">{x.bought}</Td><Td numeric>{x.quantity}</Td><Td numeric>{inr(x.loss)}</Td><Td><Badge variant={x.long_term ? "neutral" : "info"}>{x.long_term ? "Long" : "Short"}</Badge></Td></Tr>
                                    ))}</TBody></Table>
                                <p className="text-xs text-muted-foreground">Short-term losses offset any gain; long-term losses offset only long-term gains.</p>
                            </>
                        ) : <p className="text-muted-foreground">No holding is at a loss.</p>}
                    </Section>

                    <Section title="3. Wait before selling these">
                        {plan.turning_long_term.length ? (
                            <Table className="-mx-4 w-[calc(100%+2rem)]"><THead><tr><Th>Stock</Th><Th>Long-term from</Th><Th numeric>Gain</Th><Th numeric>Tax if sold now</Th></tr></THead>
                                <TBody>{plan.turning_long_term.map(x => (
                                    <Tr key={x.symbol + x.bought}><Td rowHeader>{ticker(x.symbol)}</Td><Td className="tabular-nums">{x.long_term_from}</Td><Td numeric>{inr(x.gain)}</Td><Td numeric>{inr(x.tax_if_sold_now)}</Td></Tr>
                                ))}</TBody></Table>
                        ) : <p className="text-muted-foreground">Nothing with a gain turns long-term in the next 30 days.</p>}
                        <p className="text-xs text-muted-foreground">Held more than 12 months, a gain is taxed at 12.5% above the allowance instead of 20%.</p>
                    </Section>
                </div>
            )}

            {plan && (plan.warnings.length > 0 || plan.no_price.length > 0) && (
                <Notice tone="warning" role="note" className="max-w-6xl">
                    {plan.warnings.map(w => <p key={w}>{w}</p>)}
                    {plan.no_price.length > 0 && <p>No current price for {plan.no_price.map(ticker).join(", ")}, so they're left out.</p>}
                </Notice>
            )}
            {skipped.length > 0 && (
                <details className="max-w-6xl text-xs text-muted-foreground">
                    <summary>{skipped.length} row{skipped.length === 1 ? "" : "s"} skipped</summary>
                    <ul className="mt-1 list-disc pl-5">{skipped.slice(0, 50).map(s => <li key={s}>{s}</li>)}</ul>
                </details>
            )}
            <div className="max-w-6xl"><FundGains shares={plan} /></div>
            <p className="max-w-3xl text-xs text-muted-foreground">
                Estimates under the rules for listed shares since 23 July 2024: 20% short-term, 12.5% long-term above ₹1.25 lakh a year,
                plus 4% cess. They ignore surcharge, shares bought before February 2018 and demergers; a stock with a bonus or split since your first trade is left out.
                Not tax advice.
            </p>
        </div>
    )
}
