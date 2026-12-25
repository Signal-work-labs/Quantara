import { Link } from "react-router-dom"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useDividends } from "@/hooks/usePortfolios"
import { shortDay } from "@/lib/format"
import { money, price } from "@/lib/money"

const yieldText = (v: number | null) => v == null ? "—" : `${v.toFixed(2)}%`

/** On the Portfolios page: what your stocks paid over the last 12 months at the shares you hold now, what's declared
 *  and coming, and which stocks pay nothing. */
export default function DividendIncome() {
    const { data, isLoading, isError } = useDividends()
    const totals = data?.totals ?? [], payers = data?.payers ?? [], upcoming = data?.upcoming ?? [], nonPayers = data?.non_payers ?? []
    return (
        <Panel id="dividends" info="Each dividend per share paid in the last 12 months, times the shares you hold now. It is not what you actually received if you bought or sold in between." title="Dividend income"
            description="What your stocks paid over the last 12 months, at the shares you hold now, across every portfolio.">
            {isLoading ? <PanelSkeleton rows={4} />
                : isError || !data ? <div className="p-4"><Notice tone="error">Couldn't load dividends.</Notice></div>
                : !totals.length ? <EmptyState title="No stocks with share counts yet" />
                : (
                    <div className="p-4 space-y-4">
                        <div className="flex flex-wrap gap-8">
                            {totals.map(t => (
                                <div key={t.currency}>
                                    <p className="text-sm text-muted-foreground">{t.currency === "INR" ? "Indian stocks" : "US stocks"}, a year</p>
                                    <p className="text-2xl font-semibold tabular-nums">{money(t.income, t.currency)}</p>
                                    <p className="text-xs text-muted-foreground">{yieldText(t.yield_pct)} of today's value · {yieldText(t.yield_on_cost)} of what you paid</p>
                                </div>
                            ))}
                        </div>
                        {upcoming.length > 0 && (
                            <div className="space-y-1 pt-4 border-t border-border">
                                <h3 className="text-sm font-semibold text-foreground">Coming up</h3>
                                <ul className="space-y-1">
                                    {upcoming.map(u => (
                                        <li key={`${u.ticker}-${u.ex_date}`} className="text-sm flex justify-between gap-2">
                                            <span>{u.name} <span className="text-muted-foreground">· goes ex {shortDay(u.ex_date)} · {price(u.per_share, "INR")} a share</span></span>
                                            <span className="tabular-nums shrink-0">{money(u.amount, "INR")}</span>
                                        </li>
                                    ))}
                                </ul>
                                <p className="text-xs text-muted-foreground">Hold the shares at the start of the ex date to get paid.</p>
                            </div>
                        )}
                        {payers.length > 0 && (
                            <div className="border-t border-border pt-2">
                                <Table className="-mx-4 w-[calc(100%+2rem)]">
                                    <THead><tr><Th>Stock</Th><Th numeric className="hidden sm:table-cell">Per share</Th><Th numeric>Yield</Th><Th numeric>A year</Th></tr></THead>
                                    <TBody>
                                        {payers.map(p => (
                                            <Tr key={p.ticker}>
                                                <Td rowHeader>
                                                    <Link to={`/research/${p.ticker}`} className="text-foreground hover:text-primary">{p.name}</Link>
                                                    <span className="block text-xs text-muted-foreground">{p.payments === 1 ? "1 payment" : `${p.payments} payments`}, last ex {shortDay(p.last_ex_date)}</span>
                                                </Td>
                                                <Td numeric className="hidden sm:table-cell">{price(p.per_share, p.currency)}</Td>
                                                <Td numeric>{yieldText(p.yield_pct)}</Td>
                                                <Td numeric>{money(p.income, p.currency)}</Td>
                                            </Tr>
                                        ))}
                                    </TBody>
                                </Table>
                            </div>
                        )}
                        <div className="text-xs text-muted-foreground space-y-1">
                            {nonPayers.length > 0 && <p>Paid nothing in the last 12 months: {nonPayers.join(", ")}.</p>}
                            {data.funds > 0 && <p>Your {data.funds === 1 ? "fund isn't" : `${data.funds} funds aren't`} counted: growth plans reinvest their dividends instead of paying them out.</p>}
                            <p>Past payouts at today's share count, so a stock bought recently shows income you may not have received.</p>
                        </div>
                    </div>
                )}
        </Panel>
    )
}
