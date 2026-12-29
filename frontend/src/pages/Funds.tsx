import { useDeferredValue, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Change } from "@/components/ui/data"
import { EmptyState, Notice } from "@/components/ui/feedback"
import { SearchInput } from "@/components/ui/field"
import { Select } from "@/components/ui/select"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Term } from "@/components/ui/info"
import { Chips, Segmented } from "@/components/ui/tabs"
import { fundType, fundTypes, HORIZONS, type Horizon } from "@/lib/fundTypes"

interface FundRow {
    scheme_code: number; name: string; category: string | null; group: string; plan: string; nav: number; nav_date: string
    day_change_pct: number | null; return_1y_pct: number | null; return_3y_pct: number | null; return_5y_pct: number | null
    vs_peers_3y: number | null
}
interface FundExplorer { total: number; funds: FundRow[]; groups: { group: string; count: number }[]; with_returns: number }

type Sort = "return_3y" | "return_1y" | "return_5y" | "name"
type Plan = "direct" | "regular" | "all"
const PAGE = 50
// AMFI names carry the plan and option; the table's columns already say them
const shortName = (n: string) => n.replace(/\s*-\s*(direct|regular)\s+plan.*$/i, "").replace(/\s*-\s*growth.*$/i, "")

/** Every live mutual fund: search, narrow by how long the money stays invested and then by fund type, sort by track record. */
export default function Funds() {
    const [query, setQuery] = useState("")
    const [horizon, setHorizon] = useState<Horizon | null>(null)
    const [typeId, setTypeId] = useState("all")
    const [plan, setPlan] = useState<Plan>("direct")
    const [sort, setSort] = useState<Sort>("return_3y")
    const [limit, setLimit] = useState(PAGE)
    const q = useDeferredValue(query.trim())
    // group counts don't depend on the group filter, so the last answer's (kept while the next loads) list every type
    const [groups, setGroups] = useState<FundExplorer["groups"]>([])
    const types = fundTypes(groups).filter(t => horizon === null || t.horizons.includes(horizon))
    const type = types.find(t => t.id === typeId)
    // a period with no matching types asks for a group that doesn't exist, so the list is empty rather than everything
    const group = type ? type.groups.join("|") : horizon ? types.flatMap(t => t.groups).join("|") || "-" : null
    const { data, isLoading, isError, refetch, isFetching } = useQuery({
        queryKey: ["funds", q, group, plan, sort, limit],
        queryFn: async () => (await apiClient.get<FundExplorer>("/funds", { params: { q, group: group ?? undefined, plan, sort, limit } })).data,
        placeholderData: keepPreviousData,
        staleTime: 10 * 60 * 1000,
    })
    if (data && data.groups !== groups) setGroups(data.groups)
    const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setLimit(PAGE) }

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="NAVs are from AMFI. Returns are worked out from each fund's daily NAV, compounded per year for periods over one year. Past returns do not predict future returns." title="Mutual funds" description="Every live fund, by how long you'll stay invested and by track record." />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <SearchInput aria-label="Search funds" value={query} onValueChange={reset(setQuery)} placeholder="Fund or AMC name…" className="w-full sm:w-72" />
                <Segmented label="Plan" value={plan} onValueChange={reset(setPlan)}
                    items={[{ value: "direct", label: "Direct" }, { value: "regular", label: "Regular" }, { value: "all", label: "Both" }]} />
                <Select aria-label="Sort funds" value={sort} onValueChange={reset(setSort)} className="w-48"
                    options={[{ value: "return_3y", label: "3-year return" }, { value: "return_1y", label: "1-year return" },
                        { value: "return_5y", label: "5-year return" }, { value: "name", label: "Name" }]} />
            </div>
            {groups.length > 0 && (
                <div className="space-y-3">
                    <Chips label="How long you'll stay invested" value={horizon} allLabel="Any period"
                        onValueChange={reset((h: Horizon | null) => { setHorizon(h); setTypeId("all") })}
                        items={HORIZONS.map(h => ({ value: h.value, label: h.label }))} />
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <Select aria-label="Fund type" value={type ? type.id : "all"} onValueChange={reset(setTypeId)} className="w-full sm:w-72"
                            options={[{ value: "all", label: "All fund types" }, ...types.map(t => ({ value: t.id, label: `${t.label} (${t.count.toLocaleString()})` }))]} />
                        <p className="text-sm text-muted-foreground">
                            {type?.about ? <><span className="font-medium text-foreground">{type.label}:</span> {type.about}</>
                                : HORIZONS.find(h => h.value === horizon)?.about}
                        </p>
                    </div>
                </div>
            )}
            <Panel id="fund-list" info="Growth options only, so dividends are reinvested and returns compare fairly." title={data ? `${data.total.toLocaleString()} fund${data.total === 1 ? "" : "s"}` : "Funds"}
                description={data && data.with_returns < data.total
                    ? `${data.with_returns.toLocaleString()} have a track record so far; the rest are new or still being fetched (about 100 an hour).`
                    : "Yearly returns (compounded over 3 and 5 years). \"vs peers\" is the 3-year return against the group's median."}>
                {isLoading && <PanelSkeleton rows={8} />}
                {isError && <div className="p-4"><Notice tone="error" title="Funds are unavailable right now" action={<Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>} /></div>}
                {data && data.funds.length === 0 && <EmptyState title="No funds match">Try another name, period, fund type or plan.</EmptyState>}
                {data && data.funds.length > 0 && (
                    <>
                        <Table>
                            <THead><tr>
                                <Th>Fund</Th><Th>Type</Th><Th numeric><Term name="nav" /></Th><Th numeric>Today</Th>
                                <Th numeric>1 year</Th><Th numeric>3 years</Th><Th numeric>5 years</Th><Th numeric>vs peers</Th>
                            </tr></THead>
                            <TBody>
                                {data.funds.map(f => (
                                    <Tr key={f.scheme_code}>
                                        <Td rowHeader className="max-w-[22rem]">
                                            <span className="block truncate font-medium text-foreground" title={f.name}>{shortName(f.name)}</span>
                                            <span className="text-xs text-muted-foreground">{f.plan === "direct" ? "Direct" : "Regular"} · Growth</span>
                                        </Td>
                                        <Td className="text-muted-foreground whitespace-nowrap">{fundType(f.group).label}</Td>
                                        <Td numeric title={`NAV of ${f.nav_date}`}>₹{f.nav.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</Td>
                                        <Td numeric><Change value={f.day_change_pct} /></Td>
                                        <Td numeric><Change value={f.return_1y_pct} /></Td>
                                        <Td numeric><Change value={f.return_3y_pct} /></Td>
                                        <Td numeric><Change value={f.return_5y_pct} /></Td>
                                        <Td numeric><Change value={f.vs_peers_3y} /></Td>
                                    </Tr>
                                ))}
                            </TBody>
                        </Table>
                        {data.funds.length < data.total && (
                            <div className="p-3 text-center">
                                <Button variant="outline" size="sm" disabled={isFetching || limit >= 200} onClick={() => setLimit(l => Math.min(l + PAGE, 200))}>
                                    {isFetching ? "Loading…" : limit >= 200 ? "Narrow the search to see more" : "Show more"}
                                </Button>
                            </div>
                        )}
                    </>
                )}
            </Panel>
            <p className="text-xs text-muted-foreground">Past returns don't predict future ones. Not investment advice.</p>
        </div>
    )
}
