import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import { Segmented } from "@/components/ui/tabs"
import { Badge } from "@/components/ui/badge"
import { Change } from "@/components/ui/data"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { verdictTone } from "@/lib/tone"
import Panel from "@/components/Panel"
import { SkeletonRows } from "@/components/ui/feedback"

interface Outcome {
    verdict: "Buy" | "Hold" | "Avoid"
    count: number
    stocks: number
    avg_return_pct: number
    vs_all_rated_pct: number
    share_that_rose_pct: number
}

interface TrackRecord {
    risk_level: string
    horizon_days: number
    tracking_since: string | null
    first_results_on: string | null
    all_rated_avg_return_pct: number | null
    verdicts: Outcome[]
}

const HORIZONS = [30, 90, 180] as const
// Which verdicts: from AI research reports (stocks with one), or from the numbers alone (recorded daily for the
// 500 largest NSE stocks, moderate profile), optionally only today's Nifty 50 members
const SETS = {
    ai: { label: "AI reports", params: { basis: "ai" }, what: "stocks with research reports" },
    top500: { label: "Numbers, top 500", params: { basis: "data" }, what: "the 500 largest NSE stocks, numbers-only verdicts" },
    nifty50: { label: "Numbers, Nifty 50", params: { basis: "data", universe: "nifty50" }, what: "Nifty 50 stocks, numbers-only verdicts" },
} as const
type SetKey = keyof typeof SETS
// Below this many different stocks a verdict's average is mostly luck
const MIN_STOCKS = 10
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`
const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })

/** How stocks given each verdict did afterwards, so the verdicts can be trusted or retuned on evidence. */
export default function TrackRecordCard() {
    const [horizon, setHorizon] = useState<(typeof HORIZONS)[number]>(30)
    const [set, setSet] = useState<SetKey>("ai")
    const { data, isLoading, isError } = useQuery({
        queryKey: ["trackRecord", horizon, set],
        queryFn: async () =>
            (await apiClient.get<TrackRecord>("/recommendations/track-record", { params: { horizon_days: horizon, ...SETS[set].params } })).data,
    })

    return (
        <Panel id="track-record-heading" title="How past verdicts did" info="For each past Buy, Hold or Avoid call, the stock's price change over the chosen period after the call, averaged. Past results do not predict future returns."
            description={`Average return after each Buy, Hold or Avoid call on ${SETS[set].what}${data?.risk_level ? ` (${data.risk_level.toLowerCase()} profile)` : ""}`}
            action={
                <div className="flex flex-wrap justify-end gap-2">
                    <Segmented label="Which verdicts" size="xs" value={set} onValueChange={v => setSet(v as SetKey)}
                        items={(Object.keys(SETS) as SetKey[]).map(k => ({ value: k, label: SETS[k].label }))} />
                    <Segmented label="Time after the verdict" size="xs" value={String(horizon)} onValueChange={v => setHorizon(Number(v) as (typeof HORIZONS)[number])}
                        items={HORIZONS.map(h => ({ value: String(h), label: `${h} days` }))} />
                </div>
            }>
            <div className="px-4 py-3 text-sm">
                {isLoading ? (
                    <SkeletonRows rows={3} className="p-0" />
                ) : isError || !data || !Array.isArray(data.verdicts) ? (
                    <p className="text-muted-foreground">Track record unavailable.</p>
                ) : data.verdicts.length === 0 ? (
                    <p className="text-muted-foreground">
                        {data.tracking_since && data.first_results_on
                            ? `Recording verdicts daily since ${day(data.tracking_since)}. First ${horizon}-day results on ${day(data.first_results_on)}.`
                            : set === "ai" ? "Verdicts are recorded daily once stocks have research reports; results follow after the chosen period."
                                : "Numbers-only verdicts are recorded daily from the next price update; results follow after the chosen period."}
                    </p>
                ) : (
                    <>
                        <Table bleed>
                            <THead><tr><Th>Verdict</Th><Th numeric>Stocks</Th><Th numeric>Avg return</Th><Th numeric>vs all rated</Th><Th numeric>Rose</Th></tr></THead>
                            <TBody>
                                {data.verdicts.map(v => (
                                    <Tr key={v.verdict}>
                                        <Td><Badge variant={verdictTone(v.verdict)}>{v.verdict}</Badge></Td>
                                        <Td numeric title={`${v.count} daily calls`}>{v.stocks}</Td>
                                        <Td numeric><Change value={v.avg_return_pct} /></Td>
                                        <Td numeric><Change value={v.vs_all_rated_pct} /></Td>
                                        <Td numeric>{v.share_that_rose_pct.toFixed(0)}%</Td>
                                    </Tr>
                                ))}
                            </TBody>
                        </Table>
                        {data.verdicts.some(v => v.stocks < MIN_STOCKS) && (
                            <p className="mt-2 text-xs text-q-warning">
                                Too early to judge: some verdicts cover fewer than {MIN_STOCKS} stocks, so their averages are mostly luck.
                            </p>
                        )}
                        <p className="mt-2 text-[11px] text-muted-foreground">
                            Each stock counts once, however many days it kept its verdict. All rated stocks averaged {pct(data.all_rated_avg_return_pct ?? 0)} over {horizon} days. Verdicts are working if Buy
                            beats that and Avoid trails it. Past results don't predict future returns.
                        </p>
                    </>
                )}
            </div>
        </Panel>
    )
}
