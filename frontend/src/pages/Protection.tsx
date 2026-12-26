import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from "lucide-react"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { TabPanel, Tabs } from "@/components/ui/tabs"
import Calculators from "@/components/protection/Calculators"
import FamilyPlan from "@/components/protection/FamilyPlan"
import History from "@/components/protection/History"
import InsurerRanking from "@/components/protection/InsurerRanking"
import PlanOptions from "@/components/protection/PlanOptions"
import PolicyCheck from "@/components/protection/PolicyCheck"
import ProtectionForm from "@/components/protection/ProtectionForm"
import WrittenPlan from "@/components/protection/WrittenPlan"
import { lakhs, startingProfile, useFamilyPlan, usePlanOptions, useProtection, useSaveProtection, type Insight, type Strategy } from "@/hooks/useProtection"
import { cn } from "@/lib/utils"

const SEVERITY = {
    critical: { icon: ShieldAlert, className: "text-q-risk-high", label: "Urgent" },
    warning: { icon: AlertTriangle, className: "text-foreground", label: "Worth fixing" },
    info: { icon: Info, className: "text-muted-foreground", label: "Good to know" },
} as const

function Score({ s }: { s: Strategy }) {
    const a = s.affordability
    const gaps = [s.life.gap, s.health.gap, s.parents_health?.gap ?? 0, s.critical_illness.gap, s.personal_accident.gap].filter(g => g > 0).length
    return (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 px-4 pb-4 pt-2">
            <p className="flex items-baseline gap-2">
                <span className={cn("text-4xl font-semibold tabular-nums", s.score >= 65 ? "text-q-risk-low" : s.score < 40 ? "text-q-risk-high" : "text-foreground")}>{s.score}</span>
                <span className="text-sm text-muted-foreground">/ 100 · {s.rating}</span>
            </p>
            <p className="max-w-xl text-sm text-muted-foreground">
                {gaps === 0 ? "Your cover meets what your household needs."
                    : <>{gaps} gap{gaps === 1 ? "" : "s"} to close. The recommended life and health plans cost about <span className="font-medium text-foreground">{lakhs(a.estimated_annual_premium)} a year</span>
                        {a.premium_budget > 0 && <>, against a budget of {lakhs(a.premium_budget)} (10% of income)</>}.</>}
                {(a.tax.health_saving > 0 || a.tax.life_saving_up_to > 0) && <> Under the old tax regime they'd save about {lakhs(a.tax.health_saving + a.tax.life_saving_up_to)} in tax ({a.tax.year}); the new regime gives no deduction.</>}
            </p>
        </div>
    )
}

function CoverTable({ s }: { s: Strategy }) {
    const rows = [
        { name: "Term life", need: s.life.total_need, held: s.life.existing, gap: s.life.gap, cost: s.picks.term_premium,
          note: `Income replacement ${lakhs(s.life.human_life_value)}, loans ${lakhs(s.life.liabilities)}, education ${lakhs(s.life.education_corpus)}${s.life.savings ? `, less ${lakhs(s.life.savings)} of savings` : ""}` },
        { name: "Family health", need: s.health.recommended_cover, held: s.health.existing, gap: s.health.gap, cost: s.picks.health_premium, note: s.health.notes.join(" ") },
        ...(s.parents_health ? [{ name: "Parents' health", need: s.parents_health.recommended_cover, held: s.parents_health.existing, gap: s.parents_health.gap,
            cost: s.parents_health.estimated_annual_premium, note: `Their own senior policy, priced at age ${s.parents_health.eldest_age}` }] : []),
        { name: "Critical illness", need: s.critical_illness.recommended, held: s.critical_illness.existing, gap: s.critical_illness.gap, cost: null, note: "A lump sum if a serious illness stops you working: about 3 years of income" },
        { name: "Accident & disability", need: s.personal_accident.recommended, held: s.personal_accident.existing, gap: s.personal_accident.gap, cost: null, note: "A lump sum if an accident stops you working: about 5 years of income" },
    ]
    const gap = (g: number) => g > 0 ? lakhs(g) : <span className="inline-flex items-center gap-1"><CheckCircle2 className="size-3.5" aria-hidden="true" />Covered</span>
    return (
        <div className="px-4 pb-4">
            <ul className="divide-y divide-border sm:hidden">
                {rows.map(r => (
                    <li key={r.name} className="py-3 text-sm">
                        <p className="flex justify-between gap-3 font-medium text-foreground">{r.name}
                            <span className={cn("tabular-nums", r.gap > 0 ? "text-q-risk-high" : "text-q-risk-low")}>{gap(r.gap)}</span></p>
                        <dl className="mt-1 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                            <div><dt>Needed</dt><dd className="tabular-nums text-foreground">{lakhs(r.need)}</dd></div>
                            <div><dt>You have</dt><dd className="tabular-nums text-foreground">{r.held ? lakhs(r.held) : "—"}</dd></div>
                            <div><dt>Cost a year</dt><dd className="tabular-nums text-foreground">{r.gap > 0 && r.cost ? lakhs(r.cost) : "—"}</dd></div>
                        </dl>
                        {r.note && <p className="mt-1 text-xs text-muted-foreground">{r.note}</p>}
                    </li>
                ))}
            </ul>
            <Table className="-mx-4 hidden w-[calc(100%+2rem)] sm:table">
                <THead><tr><Th>Cover</Th><Th numeric>Needed</Th><Th numeric>You have</Th><Th numeric>Gap</Th><Th numeric>Cost a year</Th></tr></THead>
                <TBody>
                    {rows.map(r => (
                        <Tr key={r.name}>
                            <Td rowHeader className="align-top">
                                <span className="font-medium text-foreground">{r.name}</span>
                                {r.note && <span className="block max-w-md text-xs text-muted-foreground">{r.note}</span>}
                            </Td>
                            <Td numeric className="align-top">{lakhs(r.need)}</Td>
                            <Td numeric className="align-top">{r.held ? lakhs(r.held) : "—"}</Td>
                            <Td numeric className={cn("align-top font-medium", r.gap > 0 ? "text-q-risk-high" : "text-q-risk-low")}>{gap(r.gap)}</Td>
                            <Td numeric className="align-top text-muted-foreground">{r.gap > 0 && r.cost ? lakhs(r.cost) : "—"}</Td>
                        </Tr>
                    ))}
                </TBody>
            </Table>
        </div>
    )
}

function Findings({ insights }: { insights: Insight[] }) {
    return (
        <ul className="divide-y divide-border/60 px-4 pb-2">
            {insights.map(i => {
                const sev = SEVERITY[i.severity]
                return (
                    <li key={i.code} className="flex gap-3 py-3">
                        <sev.icon className={cn("mt-0.5 size-4 shrink-0", sev.className)} aria-label={sev.label} />
                        <div className="min-w-0 text-sm">
                            <p className="font-medium text-foreground">{i.title}</p>
                            <p className="text-muted-foreground">{i.detail}</p>
                        </div>
                    </li>
                )
            })}
        </ul>
    )
}

const TABS = [
    { id: "overview", label: "Overview" }, { id: "plans", label: "Plans" }, { id: "insurers", label: "Insurers" },
    { id: "family", label: "Family" }, { id: "calculators", label: "Calculators" }, { id: "policy", label: "Policy check" },
    { id: "history", label: "History" },
] as const
type Tab = (typeof TABS)[number]["id"]
const NEEDS_DETAILS: Tab[] = ["plans", "insurers", "family", "history"]

function Loading({ id, isLoading, isError, onRetry, children }: { id: string; isLoading: boolean; isError: boolean; onRetry: () => void; children: React.ReactNode }) {
    if (isLoading) return <Panel id={id} title="Loading"><PanelSkeleton rows={5} /></Panel>
    if (isError) return <Panel id={id} title="Couldn't load"><div className="p-4"><Notice tone="error" onRetry={onRetry}>Couldn't load this.</Notice></div></Panel>
    return <>{children}</>
}

/** Insurance cover: what the household needs, what it holds, what the gaps cost, and what to fix first. */
export default function Protection() {
    const { data, isLoading, isError, refetch } = useProtection()
    const save = useSaveProtection()
    const [editing, setEditing] = useState(false)
    const strategy = data?.strategy
    const showForm = editing || (data && !data.profile)
    const [params, setParams] = useSearchParams()
    const tabs = TABS.filter(t => data?.profile || !NEEDS_DETAILS.includes(t.id))
    const tab: Tab = tabs.find(t => t.id === params.get("tab"))?.id ?? "overview"
    const options = usePlanOptions(!!data?.profile && (tab === "plans" || tab === "insurers"))
    const family = useFamilyPlan(!!data?.profile && tab === "family")

    const body = (
            isLoading ? <Panel id="cover" title="Your cover"><PanelSkeleton rows={5} /></Panel>
                : isError || !data ? <Notice tone="error" onRetry={() => void refetch()}>Couldn't load your cover plan.</Notice>
                : tab === "plans" ? <Loading id="plans" isLoading={options.isLoading} isError={options.isError} onRetry={() => void options.refetch()}>{options.data && <PlanOptions data={options.data} />}</Loading>
                : tab === "insurers" ? <Loading id="insurers" isLoading={options.isLoading} isError={options.isError} onRetry={() => void options.refetch()}>{options.data && <InsurerRanking data={options.data.insurers} />}</Loading>
                : tab === "family" ? <Loading id="family" isLoading={family.isLoading} isError={family.isError} onRetry={() => void family.refetch()}>{family.data && <FamilyPlan data={family.data} />}</Loading>
                : tab === "calculators" ? <Calculators profile={data.profile} />
                : tab === "policy" ? <PolicyCheck />
                : tab === "history" && strategy ? <History strategy={strategy} />
                : showForm ? (
                    <Panel id="cover-details" title="Your household"
                        description={data.profile ? undefined : "A few details about your family, money and existing policies. Age, expenses and savings start from what Quantara already knows."}>
                        <ProtectionForm start={startingProfile(data)} saving={save.isPending}
                            error={save.isError ? "Couldn't save: check the numbers and try again." : undefined}
                            onCancel={data.profile ? () => setEditing(false) : undefined}
                            onSave={p => save.mutate(p, { onSuccess: () => setEditing(false) })} />
                    </Panel>
                ) : strategy && (
                    <>
                        <Panel id="cover-score" info="0 to 100: how much of the cover you need you already have. Life counts 55%, health 35%, critical illness and accident 5% each." title="Protection score"
                            action={<Button variant="outline" size="sm" onClick={() => setEditing(true)}>Edit details</Button>}>
                            <Score s={strategy} />
                        </Panel>
                        <Panel id="cover-gaps" info="Life cover needed: the income your family relies on over your remaining working years, plus loans and children's education, less savings you can use." title="Cover and gaps" description="For your household as it is today.">
                            <CoverTable s={strategy} />
                        </Panel>
                        <Panel id="cover-findings" title="What to do" description="Most urgent first.">
                            <Findings insights={strategy.insights} />
                        </Panel>
                        <WrittenPlan />
                    </>
                )
    )

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
            <PageHeader info="Your details stay in your account. Needs are worked out from your income, expenses, loans and family. Employer cover isn't counted, because it ends with the job." title="Insurance cover" description="The cover your household needs, what you have, and what closing the gaps costs." />
            {data ? (
                <Tabs label="Insurance cover sections" value={tab} onValueChange={v => setParams(v === "overview" ? {} : { tab: v }, { replace: true })}
                    items={tabs.map(t => ({ value: t.id, label: t.label }))}>
                    <TabPanel value={tab} className="space-y-6">{body}</TabPanel>
                </Tabs>
            ) : body}
            <p role="note" className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
                <Info className="size-3 shrink-0 mt-px" aria-hidden="true" />
                <span>Guidance, not regulated insurance advice. Premiums are indicative estimates, not insurer quotes; insurers price and accept cover on their own underwriting.</span>
            </p>
        </div>
    )
}
