import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronDown } from "lucide-react"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
import { fundName } from "@/lib/format"
import { goalIdea, type GoalKind } from "@/lib/goalPlans"
import { cn } from "@/lib/utils"

interface FundRow { scheme_code: number; name: string; return_3y_pct: number | null; return_1y_pct: number | null }
const title = (g: string) => g.replace(/\b\w/g, c => c.toUpperCase()).replace("Psu", "PSU")

function TopFunds({ group }: { group: string }) {
    const { data, isLoading, isError } = useQuery({
        queryKey: ["funds", "", group, "direct", "return_3y", 3],
        queryFn: async () => (await apiClient.get<{ funds: FundRow[] }>("/funds", { params: { group, plan: "direct", sort: "return_3y", limit: 3 } })).data,
        staleTime: 10 * 60 * 1000,
    })
    const funds = Array.isArray(data?.funds) ? data.funds : []
    return (
        <li>
            <p className="font-medium text-foreground">{title(group)} funds</p>
            {isLoading ? <p className="text-muted-foreground">Loading…</p>
                : isError ? <p className="text-muted-foreground">Couldn't load these funds.</p>
                : funds.length === 0 ? <p className="text-muted-foreground">No funds with a track record yet.</p>
                : <ul className="mt-0.5 space-y-0.5">
                    {funds.map(f => {
                        const [years, value] = f.return_3y_pct != null ? [3, f.return_3y_pct] : [1, f.return_1y_pct]
                        return (
                            <li key={f.scheme_code} className="flex justify-between gap-3">
                                <span className="min-w-0 truncate">{fundName(f.name)}</span>
                                {value != null && <span className="shrink-0 tabular-nums text-muted-foreground">{value.toFixed(1)}% a year, {years}y</span>}
                            </li>
                        )
                    })}
                </ul>}
        </li>
    )
}

/** Where to keep a goal's money: the mix for the time left, the best-performing direct funds in each suggested group,
 *  and places other than funds. */
function GoalIdeas({ kind, months }: { kind: GoalKind | undefined; months: number }) {
    const idea = goalIdea(kind, months)
    return (
        <div className="mt-2 space-y-2 rounded-md border border-border p-3 text-xs">
            <p className="text-foreground">{idea.mix}</p>
            <ul className="space-y-2">{idea.groups.map(g => <TopFunds key={g} group={g} />)}</ul>
            <div>
                <p className="font-medium text-foreground">Outside mutual funds</p>
                <ul className="list-disc pl-4 text-muted-foreground">{idea.sources.map(s => <li key={s}>{s}</li>)}</ul>
            </div>
            <p className="text-muted-foreground">
                Direct plans with the best 3-year return in their group; past returns don't promise future ones.{" "}
                <Link to="/funds" className="underline">Compare all funds</Link>
            </p>
        </div>
    )
}

/** "Where to invest for it", opening the ideas; funds load only once it's open. */
export default function GoalIdeasToggle({ kind, months }: { kind: GoalKind | undefined; months: number }) {
    const [open, setOpen] = useState(false)
    return (
        <>
            <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
                className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                Where to invest for it <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden="true" />
            </button>
            {open && <GoalIdeas kind={kind} months={months} />}
        </>
    )
}
