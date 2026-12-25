import { useState } from "react"
import Panel from "@/components/Panel"
import { FileButton } from "@/components/ui/button"
import { Input } from "@/components/ui/field"
import { Notice } from "@/components/ui/feedback"
import { Select } from "@/components/ui/select"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import apiClient, { apiErrorDetail } from "@/lib/api"

interface Row { fy: string; fund: string; isin: string; equity: boolean; short_term: number; long_term: number }
interface Gains { rows: Row[]; errors: string[] }

const EXEMPTION = 125_000, STCG = 0.2, LTCG = 0.125, CESS = 0.04
const inr = (n: number) => `${n < 0 ? "−" : ""}₹${Math.abs(Math.round(n)).toLocaleString("en-IN")}`
const sum = (rows: Row[], pick: (r: Row) => number) => rows.reduce((s, r) => s + pick(r), 0)

/** Tax on a year's fund gains: equity funds at 20% short-term and 12.5% long-term above what's left of the allowance;
 *  other funds' long-term gains at 12.5%, their short-term gains at your slab rate (not estimated). A short-term loss
 *  offsets long-term gains; a long-term loss only carries forward.
 *  shortcut: fund and share losses aren't netted against each other, and FY 2024-25 sales before 23 July used older
 *  rates; upgrade if someone sells at a loss across both or files for that year. */
function fundTax(rows: Row[], allowance: number) {
    const equity = rows.filter(r => r.equity), other = rows.filter(r => !r.equity)
    let st = sum(equity, r => r.short_term), lt = sum(equity, r => r.long_term)
    if (st < 0) { lt += st; st = 0 }
    const taxedLt = Math.max(0, Math.max(0, lt) - allowance)
    const otherLt = Math.max(0, sum(other, r => r.long_term))
    return {
        equityShort: sum(equity, r => r.short_term), equityLong: sum(equity, r => r.long_term),
        otherShort: sum(other, r => r.short_term), otherLong: sum(other, r => r.long_term),
        allowanceLeft: Math.max(0, allowance - Math.max(0, lt)),
        tax: (st * STCG + taxedLt * LTCG + otherLt * LTCG) * (1 + CESS),
    }
}

/** On the Tax page: realised mutual fund gains from a detailed CAMS/KFintech statement. `shares` is what the
 *  tradebook above says for its year, so both share the one allowance. */
export default function FundGains({ shares }: { shares: { financial_year: string; exemption_left: number } | null }) {
    const [password, setPassword] = useState("")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [gains, setGains] = useState<Gains | null>(null)
    const [year, setYear] = useState("")

    const load = async (file: File) => {
        setBusy(true)
        setError(null)
        try {
            const body = new FormData()
            body.append("file", file)
            body.append("password", password)
            const data = (await apiClient.post<Gains>("/tax/fund-gains", body)).data
            const rows = Array.isArray(data?.rows) ? data.rows : []
            setGains({ rows, errors: Array.isArray(data?.errors) ? data.errors : [] })
            setYear([...new Set(rows.map(r => r.fy))].sort().at(-1) ?? "")
            setPassword("")
        } catch (err) {
            setGains(null)
            setError(apiErrorDetail(err) ?? "Couldn't read that statement. Please try again.")
        } finally {
            setBusy(false)
        }
    }

    const years = gains ? [...new Set(gains.rows.map(r => r.fy))].sort().reverse() : []
    const rows = gains?.rows.filter(r => r.fy === year) ?? []
    const sharesSameYear = shares?.financial_year === year
    const t = fundTax(rows, sharesSameYear ? shares.exemption_left : EXEMPTION)

    return (
        <Panel id="tax-fund-gains" info="Units are matched first in, first out, as the tax rules require. Long-term or short-term depends on how long each lot was held." title="Mutual fund gains"
            description="From a detailed consolidated account statement (CAS) covering every transaction since your first purchase: on camsonline.com, Statements, CAS – CAMS+KFintech, Detailed, period Since inception. The PDF and password are used for this answer only and aren't saved.">
            <div className="p-4 space-y-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                    <Input type="password" autoComplete="off" aria-label="CAS password" placeholder="CAS password" className="h-8 w-40"
                        value={password} onChange={e => setPassword(e.target.value)} />
                    <FileButton size="sm" accept="application/pdf,.pdf" inputLabel="CAS statement PDF" label={busy ? "Working…" : "Choose CAS PDF"}
                        disabled={!password} loading={busy} onFiles={files => void load(files[0])} />
                </div>
                {error && <Notice tone="error">{error}</Notice>}
                {gains && !gains.rows.length && <p className="text-muted-foreground">No fund sales in this statement, so no gains to report.</p>}
                {rows.length > 0 && (
                    <>
                        {years.length > 1 && (
                            <Select aria-label="Financial year" size="sm" className="w-40" value={year} onValueChange={setYear}
                                options={years.map(y => ({ value: y, label: `FY ${y}` }))} />
                        )}
                        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 max-w-md">
                            <dt className="text-muted-foreground">Equity funds, short-term</dt><dd className="tabular-nums text-right">{inr(t.equityShort)}</dd>
                            <dt className="text-muted-foreground">Equity funds, long-term</dt><dd className="tabular-nums text-right">{inr(t.equityLong)}</dd>
                            {(t.otherShort !== 0 || t.otherLong !== 0) && <>
                                <dt className="text-muted-foreground">Other funds, short-term</dt><dd className="tabular-nums text-right">{inr(t.otherShort)}</dd>
                                <dt className="text-muted-foreground">Other funds, long-term</dt><dd className="tabular-nums text-right">{inr(t.otherLong)}</dd>
                            </>}
                            <dt className="text-muted-foreground">Estimated tax{t.otherShort > 0 ? " (besides slab-rate gains)" : ""}</dt><dd className="tabular-nums text-right font-medium">{inr(t.tax)}</dd>
                            <dt className="text-muted-foreground">Tax-free long-term allowance left</dt><dd className="tabular-nums text-right">{inr(t.allowanceLeft)}</dd>
                        </dl>
                        <p className="text-xs text-muted-foreground">
                            {sharesSameYear ? "The allowance left is after the share gains in your tradebook above." : "Share gains for the same year use the same ₹1.25 lakh allowance; upload your tradebook above to count them."}
                            {t.otherShort > 0 && " Short-term gains on debt and other non-equity funds are added to your income and taxed at your slab rate."}
                        </p>
                        <Table className="-mx-4 w-[calc(100%+2rem)]">
                            <THead><tr><Th>Fund</Th><Th numeric>Short-term</Th><Th numeric>Long-term</Th></tr></THead>
                            <TBody>{rows.map(r => (
                                <Tr key={r.fund}><Td rowHeader>{r.fund}<span className="block text-xs text-muted-foreground">{r.equity ? "Equity fund" : "Debt or other fund"}</span></Td>
                                    <Td numeric>{inr(r.short_term)}</Td><Td numeric>{inr(r.long_term)}</Td></Tr>
                            ))}</TBody>
                        </Table>
                    </>
                )}
                {gains && gains.errors.length > 0 && <Notice tone="warning" role="note">{gains.errors.map(e => <p key={e}>Left out: {e}</p>)}</Notice>}
                <p className="text-xs text-muted-foreground">
                    Lots are matched first in, first out. Equity funds turn long-term after 12 months; debt funds bought from April 2023 are short-term however long you hold them.
                    Long-term figures use the 31 January 2018 value for older units. Estimates for sales from 23 July 2024, plus 4% cess, without surcharge. Not tax advice.
                </p>
            </div>
        </Panel>
    )
}
