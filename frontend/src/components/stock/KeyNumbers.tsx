import { Link } from "react-router-dom"
import Panel from "@/components/Panel"
import { riskWord } from "@/components/dashboard/riskWord"
import type { StockSearchItem } from "@/types/api"

const pctText = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? "—" : `${v.toFixed(digits)}%`)

/** The figures people check first, each with a line on what it means. */
export default function KeyNumbers({ ticker, stock, riskScore }: { ticker: string; stock: StockSearchItem | null | undefined; riskScore: number | null }) {
    const beta = stock?.beta ?? null
    const rows: [string, string, string][] = [
        ["Risk", riskScore === null ? "—" : `${riskWord(riskScore)} · ${Math.round(riskScore)}/100`, "Price swings, debt, earnings and valuation combined; higher is riskier"],
        ["Market cap", stock?.cap && stock.cap !== "N/A" ? stock.cap : "—", "What the whole company is worth at today's price"],
        ["P/E", stock?.pe ? `${stock.pe.toFixed(1)}×` : "—", "Price for each rupee of yearly profit"],
        ["Return on equity", pctText(stock?.roe_pct), "Profit made on shareholders' money each year"],
        ["Debt to equity", stock?.debt_to_equity != null ? stock.debt_to_equity.toFixed(2) : "—", "Borrowing compared with shareholders' money"],
        ["Dividend yield", pctText(stock?.dividend_yield_pct, 2), "Yearly dividend as a share of the price"],
        ["1-year return", pctText(stock?.return_1y_pct), "Price change over the last 12 months"],
        ["Beta", beta === null ? "—" : beta.toFixed(2), beta === null ? "How much it moves with the market"
            : Math.abs(beta) < 0.3 ? "Barely moves with the market"
            : `Moves about ${Math.abs(beta).toFixed(1)}× as much as the market${beta < 0 ? ", often the other way" : ""}`],
    ]
    return (
        <Panel id="key-numbers" title="Key numbers"
            action={<Link to={`/risk/${ticker}`} className="text-xs font-medium text-primary hover:underline">Full risk breakdown</Link>}>
            <dl className="grid grid-cols-2 gap-2 p-4 pt-3">
                {rows.map(([label, value, help], i) => (
                    <div key={label} className={i === 0 ? "col-span-2 rounded-lg bg-muted/60 p-3" : "rounded-lg bg-muted/60 p-3"}>
                        <dt className="text-xs font-bold text-foreground">{label}</dt>
                        <dd className="font-display text-base font-semibold tabular-nums text-foreground">{value === "—" ? <span className="text-sm font-normal text-muted-foreground">No data yet</span> : value}</dd>
                        <dd className="text-xs leading-snug text-muted-foreground">{help}</dd>
                    </div>
                ))}
            </dl>
        </Panel>
    )
}
