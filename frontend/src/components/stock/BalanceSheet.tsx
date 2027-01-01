import { useQuery } from "@tanstack/react-query"
import Panel from "@/components/Panel"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import api from "@/lib/api"

export interface BalanceSheetRow {
    period_end: string
    assets: number | null
    equity: number | null
    borrowings: number | null
    cash: number | null
    debt_to_equity: number | null
    operating_cash_flow: number | null
    capex: number | null
    free_cash_flow: number | null
    cash_flow_months: 6 | 12 | null
}

const SHOWN = 4
const crore = (v: number | null) => v === null ? "—" : `₹${(v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`
const period = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" })

const ROWS: { label: string; value: (r: BalanceSheetRow) => string }[] = [
    { label: "Total assets", value: r => crore(r.assets) },
    { label: "Shareholders' equity", value: r => crore(r.equity) },
    { label: "Borrowings", value: r => crore(r.borrowings) },
    { label: "Cash", value: r => crore(r.cash) },
    { label: "Debt to equity", value: r => r.debt_to_equity === null ? "—" : r.debt_to_equity.toFixed(2) },
    { label: "Cash from operations", value: r => crore(r.operating_cash_flow) },
    { label: "Spent on plant and equipment", value: r => crore(r.capex) },
    { label: "Free cash flow", value: r => crore(r.free_cash_flow) },
]

/** The balance sheet at each half-year and year end, and the cash the business made, from the company's NSE filings. */
export default function BalanceSheet({ ticker }: { ticker: string }) {
    // Same request as the Sales and profit card, so react-query serves it once
    const { data } = useQuery({
        queryKey: ["resultsHistory", ticker],
        queryFn: async () => (await api.get<{ balance_sheets?: BalanceSheetRow[] }>(`/stocks/${ticker}/results`)).data,
        enabled: !!ticker,
        staleTime: 60 * 60 * 1000,
        retry: false,
    })
    const sheets = (Array.isArray(data?.balance_sheets) ? data.balance_sheets : []).slice(-SHOWN)
    if (!sheets.length) return null
    return (
        <Panel id="balance-sheet" title="Balance sheet and cash flow"
            description="At each half-year and year end, as filed with NSE"
            info="Cash flow is year to date: six months at a half-year end, the whole year at the year end. Free cash flow is cash from operations less spending on plant and equipment. Banks file no borrowings split or plant spending, so those stay blank.">
            <Table label={`Balance sheet and cash flow, ${ticker}`} className="mb-2">
                <THead>
                    <tr>
                        <Th sticky>Period end</Th>
                        {sheets.map(s => (
                            <Th key={s.period_end} numeric>
                                {period(s.period_end)}
                                {s.cash_flow_months && <div className="text-xs font-normal text-muted-foreground">{s.cash_flow_months === 12 ? "year" : "6 months"}</div>}
                            </Th>
                        ))}
                    </tr>
                </THead>
                <TBody>
                    {ROWS.map(row => (
                        <Tr key={row.label}>
                            <Td sticky rowHeader>{row.label}</Td>
                            {sheets.map(s => <Td key={s.period_end} numeric>{row.value(s)}</Td>)}
                        </Tr>
                    ))}
                </TBody>
            </Table>
        </Panel>
    )
}
