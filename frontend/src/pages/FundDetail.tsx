import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft } from "lucide-react"
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import apiClient from "@/lib/api"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Change } from "@/components/ui/data"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Segmented } from "@/components/ui/tabs"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import Donut from "@/components/ui/Donut"
import StockBadge from "@/components/ui/StockBadge"
import { fundType, shortName } from "@/lib/fundTypes"
import { cn } from "@/lib/utils"

interface FundRow {
    scheme_code: number; name: string; category: string | null; group: string; plan: string; nav: number; nav_date: string
    day_change_pct: number | null; return_1y_pct: number | null; return_3y_pct: number | null; return_5y_pct: number | null; vs_peers_3y: number | null
}
interface FundDetailData {
    fund: FundRow; isin: string | null; peers: number; peer_median_3y: number | null; rank_3y: number | null
    history: { date: string; nav: number }[] | null
}
interface FundHoldingsData {
    as_of: string | null
    holdings: { name: string; ticker: string | null; kind: string; sector: string | null; weight: number }[]
    sectors: { name: string; weight: number }[]
    kinds: { name: string; weight: number }[]
}
const SHOWN = 15

const RANGES = [{ value: "1", label: "1Y" }, { value: "3", label: "3Y" }, { value: "5", label: "5Y" }] as const
const KIND_WORD: Record<string, string> = { equity: "Stocks", debt: "Bonds", cash: "Cash", gold: "Gold", other: "Other" }
const nav = (v: number) => `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" })

function NavChart({ history }: { history: { date: string; nav: number }[] }) {
    const [range, setRange] = useState<"1" | "3" | "5">("3")
    const last = history[history.length - 1]
    const from = new Date(`${last.date}T00:00:00`)
    from.setFullYear(from.getFullYear() - Number(range))
    const start = from.toISOString().slice(0, 10)
    const points = history.filter(p => p.date >= start)
    const change = points.length > 1 ? (last.nav / points[0].nav - 1) * 100 : null
    const up = (change ?? 0) >= 0
    const colour = up ? "hsl(var(--q-positive))" : "hsl(var(--q-risk))"
    return (
        <Panel id="nav-chart" title="NAV over time" description={change == null ? undefined : <>Over {range === "1" ? "the last year" : `${range} years`}: <Change value={Math.round(change * 10) / 10} className="font-medium" /> in all, not per year</>}
            action={<Segmented label="Period" size="xs" value={range} onValueChange={setRange} items={RANGES} />}>
            {points.length < 2 ? <PanelMessage>Not enough history for this period yet.</PanelMessage> : (
                <figure className="h-64 px-2 pb-3" aria-label={`NAV from ${day(points[0].date)} to ${day(last.date)}`}>
                    <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                            <defs>
                                <linearGradient id="fund-nav-fill" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={colour} stopOpacity={0.25} />
                                    <stop offset="100%" stopColor={colour} stopOpacity={0} />
                                </linearGradient>
                            </defs>
                            <XAxis dataKey="date" tickFormatter={day} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} minTickGap={50} />
                            <YAxis domain={["auto", "auto"]} width={56} tickFormatter={v => `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`}
                                tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} />
                            <Tooltip contentStyle={{ backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", color: "hsl(var(--foreground))", fontSize: "12px" }}
                                labelFormatter={d => day(String(d))} formatter={v => [nav(Number(v)), "NAV"]} />
                            <Area type="monotone" dataKey="nav" stroke={colour} strokeWidth={2} fill="url(#fund-nav-fill)" isAnimationActive={false} />
                        </AreaChart>
                    </ResponsiveContainer>
                </figure>
            )}
        </Panel>
    )
}

function Stat({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <div className={cn("rounded-lg border border-border bg-card p-4", className)}>
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
            <div className="mt-1 font-display text-xl font-semibold tabular-nums text-foreground">{children}</div>
        </div>
    )
}

/** What the fund owns. Its own request: the first look at a fund nobody holds fetches the portfolio, which takes a few seconds. */
function Holdings({ schemeCode }: { schemeCode: string }) {
    const [all, setAll] = useState(false)
    const { data, isLoading } = useQuery({
        queryKey: ["fund", schemeCode, "holdings"],
        queryFn: async () => (await apiClient.get<FundHoldingsData>(`/funds/${schemeCode}/holdings`)).data,
        staleTime: 60 * 60 * 1000,
        retry: false,
    })
    const holdings = Array.isArray(data?.holdings) ? data.holdings : []
    const stocks = holdings.filter(h => h.kind === "equity").length
    const kinds = Array.isArray(data?.kinds) ? data.kinds : []
    const sectors = Array.isArray(data?.sectors) ? data.sectors : []
    const shown = all ? holdings : holdings.slice(0, SHOWN)
    return (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
            <Panel id="holdings" className="lg:col-span-2" title="What it holds"
                description={holdings.length > 0 ? `${stocks > 0 ? `${stocks} stock${stocks === 1 ? "" : "s"}` : `${holdings.length} holdings`}${data?.as_of ? `, from the fund's portfolio of ${day(data.as_of)}` : ""}` : undefined}>
                {isLoading ? <PanelMessage>Getting the fund's latest portfolio…</PanelMessage>
                    : holdings.length === 0 ? <PanelMessage>We couldn't find this fund's portfolio. Fund houses publish them monthly; we'll look again in a week.</PanelMessage> : (
                    <>
                        <Table>
                            <THead><tr><Th>Holding</Th><Th>Sector</Th><Th numeric>Share of fund</Th></tr></THead>
                            <TBody>
                                {shown.map(h => (
                                    <Tr key={`${h.name}-${h.weight}`}>
                                        <Td rowHeader className="max-w-[18rem]">
                                            <span className="flex items-center gap-2">
                                                {h.kind === "equity" && <StockBadge ticker={h.ticker ?? h.name} name={h.name} size="sm" />}
                                                {h.ticker
                                                    ? <Link to={`/research/${h.ticker}`} className="truncate font-medium text-foreground hover:text-primary hover:underline">{h.name}</Link>
                                                    : <span className="truncate text-foreground">{h.name}</span>}
                                            </span>
                                        </Td>
                                        <Td className="text-muted-foreground">{h.sector ?? KIND_WORD[h.kind] ?? h.kind}</Td>
                                        <Td numeric>
                                            <span className="inline-flex items-center justify-end gap-2">
                                                <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:inline-block" aria-hidden="true">
                                                    <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(h.weight * 8, 100)}%` }} />
                                                </span>
                                                {h.weight.toFixed(2)}%
                                            </span>
                                        </Td>
                                    </Tr>
                                ))}
                            </TBody>
                        </Table>
                        {holdings.length > SHOWN && (
                            <div className="p-3 text-center">
                                <Button variant="outline" size="sm" onClick={() => setAll(a => !a)}>{all ? `Show the top ${SHOWN}` : `Show all ${holdings.length}`}</Button>
                            </div>
                        )}
                    </>
                )}
            </Panel>
            <div className="space-y-6">
                {kinds.length > 0 && (
                    <Panel id="mix" title="What it owns">
                        <Donut label="Stocks, bonds and cash" segments={kinds.map(k => ({ name: KIND_WORD[k.name] ?? k.name, share: k.weight }))} />
                    </Panel>
                )}
                {sectors.length > 0 && (
                    <Panel id="sectors" title="Sectors" description="Of the stocks it holds">
                        <Donut label="Sectors" segments={sectors.map(s => ({ name: s.name, share: s.weight }))} />
                    </Panel>
                )}
            </div>
        </div>
    )
}

/** One mutual fund: NAV over time, returns against its peers, and what it holds. */
export default function FundDetail() {
    const { schemeCode = "" } = useParams()
    const valid = /^\d{1,9}$/.test(schemeCode)
    const { data, isLoading, isError } = useQuery({
        queryKey: ["fund", schemeCode],
        queryFn: async () => (await apiClient.get<FundDetailData>(`/funds/${schemeCode}`)).data,
        enabled: valid,
        retry: false,
    })
    const back = <Link to="/funds" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"><ChevronLeft className="size-4" aria-hidden="true" />All funds</Link>
    if (!valid || isError) return <div className="space-y-6">{back}<Notice tone="warning">We couldn't find that fund. It may have closed or merged into another.</Notice></div>
    if (isLoading || !data?.fund) return <div className="space-y-6">{back}<PanelSkeleton /></div>
    const { fund } = data
    const type = fundType(fund.group).label
    return (
        <div className="space-y-6">
            {back}
            <PageHeader title={shortName(fund.name)}
                description={`${type} · ${fund.plan === "direct" ? "Direct" : "Regular"} plan · Growth${fund.category ? ` · ${fund.category}` : ""}`}
                info="NAVs are from AMFI and the history from mfapi.in. Returns over one year are per year, compounded. Past returns do not predict future returns." />

            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <Stat label={<><Term name="nav" /> · {day(fund.nav_date)}</>} className="col-span-2 md:col-span-1">
                    {nav(fund.nav)} <Change value={fund.day_change_pct} arrow className="ml-1 text-sm font-medium" />
                </Stat>
                <Stat label="1 year"><Change value={fund.return_1y_pct} /></Stat>
                <Stat label="3 years, per year"><Change value={fund.return_3y_pct} /></Stat>
                <Stat label="5 years, per year"><Change value={fund.return_5y_pct} /></Stat>
                <Stat label="vs similar funds, 3 years"><Change value={fund.vs_peers_3y} /></Stat>
            </div>

            {data.history ? <NavChart history={data.history} /> : <Notice tone="info">The NAV history isn't available right now. Try again later.</Notice>}

            {data.rank_3y != null && data.peer_median_3y != null && (
                <Panel id="peers" title="Against similar funds" description={`${type}, ${fund.plan} plans, over 3 years`}>
                    <div className="space-y-3 p-4 pt-2">
                        <p className="text-sm text-foreground">
                            Ranks <span className="font-semibold">#{data.rank_3y}</span> of {data.peers} funds. The middle fund returned{" "}
                            <span className="font-semibold tabular-nums">{data.peer_median_3y.toFixed(1)}%</span> a year.
                        </p>
                        <div className="relative h-2 rounded-full bg-muted" role="img" aria-label={`Rank ${data.rank_3y} of ${data.peers}`}>
                            <span className="absolute inset-y-0 left-0 rounded-full bg-primary/30" style={{ width: `${100 - ((data.rank_3y - 1) / Math.max(data.peers - 1, 1)) * 100}%` }} />
                            <span className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary shadow"
                                style={{ left: `${100 - ((data.rank_3y - 1) / Math.max(data.peers - 1, 1)) * 100}%` }} />
                        </div>
                        <p className="flex justify-between text-xs text-muted-foreground"><span>Worst</span><span>Best</span></p>
                    </div>
                </Panel>
            )}

            <Holdings schemeCode={schemeCode} />
        </div>
    )
}
