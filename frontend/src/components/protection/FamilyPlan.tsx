import Panel from "@/components/Panel"
import { lakhs, type CoverType, type FamilyMember, type FamilyPlan as Plan } from "@/hooks/useProtection"
import { cn } from "@/lib/utils"

const COVER: Record<CoverType, string> = { term_life: "Term life", health: "Health", critical_illness: "Critical illness", personal_accident: "Accident & disability" }
const BUY_AS = { own_policy: "own policy", family_floater: "family floater", senior_policy: "senior policy" } as const
const ROLE = { you: "You", spouse: "Partner", child: "Child", parent: "Parent", sibling: "Sibling" } as const

const who = (m: FamilyMember) => `${ROLE[m.role]}${m.age !== null ? `, ${m.age}${m.age_assumed ? " (assumed)" : ""}` : ""}${m.earning ? " · earning" : ""}`

/** What each person in the household should hold, how to buy it and what it costs. */
export default function FamilyPlan({ data }: { data: Plan }) {
    const name = (id: string) => { const m = data.members.find(x => x.id === id); return m ? ROLE[m.role] + (m.role === "child" || m.role === "parent" || m.role === "sibling" ? ` ${id.split("-")[1]}` : "") : id }
    return (
        <div className="space-y-6">
            <Panel id="family-total" info="The total yearly premium for every policy recommended across the household, and what share of household income it takes." title="To buy for the whole family"
                description={`${data.share_of_household_income}% of household income. ${data.additional_annual_premium > 0 ? `${lakhs(data.additional_annual_premium)} of it is beyond the plan on the Overview tab (your partner's and the optional covers).` : ""}`}
                action={<span className="text-lg font-semibold tabular-nums text-foreground">{lakhs(data.total_annual_premium)}<span className="text-sm font-normal text-muted-foreground"> a year</span></span>}>
                <ul className="flex flex-wrap gap-2 px-4 pb-4">
                    {data.members.map(m => <li key={m.id} className="rounded-full border border-border px-3 py-1 text-xs text-foreground">{who(m)}</li>)}
                </ul>
            </Panel>
            <Panel id="family-policies" title="Policies" description="Essential first. Covered means what you hold already meets it.">
                <ul className="divide-y divide-border/60 px-4 pb-2">
                    {[...data.policies].sort((a, b) => ["essential", "recommended", "optional"].indexOf(a.priority) - ["essential", "recommended", "optional"].indexOf(b.priority)).map(p => (
                        <li key={p.id} className="space-y-1 py-3 text-sm">
                            <p className="flex flex-wrap justify-between gap-2">
                                <span className="font-medium text-foreground">{COVER[p.type]} · {lakhs(p.cover)}
                                    <span className="font-normal text-muted-foreground"> for {p.covers.map(name).join(", ")}, {BUY_AS[p.buy_as]}</span></span>
                                <span className={cn("tabular-nums", p.status === "covered" ? "text-q-risk-low" : "text-foreground")}>
                                    {p.status === "covered" ? "Covered" : `${lakhs(p.annual_premium)} a year`}</span>
                            </p>
                            <p className="text-xs"><span className={cn("font-medium", p.priority === "essential" ? "text-q-risk-high" : "text-muted-foreground")}>{p.priority}</span>
                                <span className="text-muted-foreground"> · {p.reason}</span></p>
                            {p.look_for.length > 0 && (
                                <details className="text-xs text-muted-foreground">
                                    <summary className="cursor-pointer text-primary">What to look for in the policy</summary>
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4">{p.look_for.map(l => <li key={l.feature}><span className="text-foreground">{l.feature}</span>: {l.why}</li>)}</ul>
                                </details>
                            )}
                        </li>
                    ))}
                </ul>
            </Panel>
            {data.members.some(m => m.notes.length || m.not_needed.length) && (
                <Panel id="family-notes" title="Who doesn't need what">
                    <ul className="space-y-2 px-4 pb-4 text-xs text-muted-foreground">
                        {data.members.flatMap(m => [
                            ...m.not_needed.map(n => <li key={`${m.id}-${n.type}`}><span className="text-foreground">{who(m)}: no {COVER[n.type].toLowerCase()}.</span> {n.reason}</li>),
                            ...m.notes.map(n => <li key={`${m.id}-${n}`}><span className="text-foreground">{who(m)}:</span> {n}</li>),
                        ])}
                    </ul>
                </Panel>
            )}
        </div>
    )
}
