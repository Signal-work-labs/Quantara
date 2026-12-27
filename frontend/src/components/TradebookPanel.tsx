import { useState } from "react"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button, FileButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Term } from "@/components/ui/info"
import { useSaveTradebook, useTradebook } from "@/hooks/usePortfolios"
import { apiErrorDetail } from "@/lib/api"
import { shortDay } from "@/lib/format"
import { fileAsCsv } from "@/lib/holdingsCsv"
import { parseTradebookCsv, type TradeRow } from "@/lib/tradebookCsv"
import { pct, tone } from "@/lib/money"
import { cn, timeAgo } from "@/lib/utils"

/** A portfolio's buy history: it gives the rebalancing plan real tax figures, and the portfolio its XIRR. */
export default function TradebookPanel({ id }: { id: number }) {
    const { data: raw, isLoading } = useTradebook(id)
    const data = raw?.imported_at && raw.gaps ? raw : null  // anything else reads as "not imported"
    const save = useSaveTradebook(id)
    const [notes, setNotes] = useState<string[]>([])
    const [error, setError] = useState<string | null>(null)

    const load = async (files: FileList) => {
        setError(null)
        const trades: TradeRow[] = []
        const skipped: string[] = []
        for (const file of Array.from(files)) {
            try {
                const parsed = parseTradebookCsv(await fileAsCsv(file))
                trades.push(...parsed.trades)
                skipped.push(...parsed.skipped.map(s => `${file.name}, ${s}`))
            } catch (err) {
                skipped.push(`${file.name}: ${err instanceof Error ? err.message : "unreadable"}`)
            }
        }
        setNotes(skipped)
        if (!trades.length) { setError("No trades found in the chosen files."); return }
        save.mutate(trades, { onError: err => setError(apiErrorDetail(err) ?? "Couldn't import the tradebook. Please try again.") })
    }

    const picker = (label: string) => (
        <FileButton accept=".csv,.xlsx,.xls,text/csv" multiple inputLabel="Tradebook files" label={save.isPending ? "Importing…" : label}
            loading={save.isPending} onFiles={files => void load(files)} />
    )

    return (
        <Panel id={`tradebook-${id}`} info="Zerodha: Console → Reports → Tradebook (equity). Groww: Reports → Stocks P&L or order history. Pick files covering every buy of what you still hold. Your buys and sells give each holding's real cost and dates, which tax harvesting and gain figures need." title="Tradebook"
            description="Your broker's trade history for this portfolio.">
            {isLoading ? <PanelSkeleton rows={2} /> : (
                <div className="p-4 space-y-3 text-sm">
                    {data ? (
                        <>
                            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                <div>
                                    <dt className="text-xs text-muted-foreground">Annual return (<Term name="xirr" />)</dt>
                                    <dd className={cn("text-lg font-semibold tabular-nums", tone(data.xirr))}>{data.xirr === null ? "—" : pct(data.xirr)}</dd>
                                </div>
                                <div>
                                    <dt className="text-xs text-muted-foreground">Trades</dt>
                                    <dd className="tabular-nums">{data.trades.toLocaleString()}{data.first_trade && <span className="text-xs text-muted-foreground"> since {shortDay(data.first_trade)} {data.first_trade.slice(0, 4)}</span>}</dd>
                                </div>
                                <div>
                                    <dt className="text-xs text-muted-foreground">Imported</dt>
                                    <dd>{timeAgo(data.imported_at)}</dd>
                                </div>
                            </dl>
                            <p className="text-xs text-muted-foreground">
                                The rebalancing plan now uses your buy dates: it prefers long-term gains, shows the tax on each sale and says when waiting a few weeks would cut it.
                                {data.xirr === null && " XIRR needs a month of history and a current price for every stock still held."}
                            </p>
                            {data.gaps.length > 0 && (
                                <Notice tone="warning" title="The tradebook doesn't explain every holding">
                                    <p>These are left out of tax figures until a file with their missing buys is added:</p>
                                    <ul className="tabular-nums text-xs">
                                        {data.gaps.map(g => <li key={g.ticker}>{g.ticker}: {g.portfolio_shares} held, {g.tradebook_shares} in the tradebook</li>)}
                                    </ul>
                                </Notice>
                            )}
                            {data.warnings.length > 0 && (
                                <ul className="list-disc pl-5 text-xs text-muted-foreground space-y-0.5">{data.warnings.map(w => <li key={w}>{w}</li>)}</ul>
                            )}
                            <div className="flex flex-wrap gap-2">
                                {picker("Replace with new files")}
                                <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate(null)}>Remove</Button>
                            </div>
                        </>
                    ) : (
                        <>
                            <p className="text-muted-foreground">
                                Without buy dates the app can't tell short-term gains (20% tax) from long-term ones (12.5%, the first ₹1.25 lakh a year free),
                                so the rebalancing plan assumes the worst. Import your tradebook to get real tax figures and this portfolio's annual return.
                            </p>
                            {picker("Import tradebook files")}
                        </>
                    )}
                    {error && <Notice tone="error">{error}</Notice>}
                    {notes.length > 0 && (
                        <details className="text-xs text-muted-foreground">
                            <summary className="cursor-pointer">{notes.length} row{notes.length === 1 ? "" : "s"} skipped</summary>
                            <ul className="mt-1 space-y-0.5">{notes.slice(0, 50).map((n, i) => <li key={i}>{n}</li>)}</ul>
                        </details>
                    )}
                    <p className="text-xs text-muted-foreground">Trades are saved with this portfolio and only you can see them. Remove deletes them.</p>
                </div>
            )}
        </Panel>
    )
}
