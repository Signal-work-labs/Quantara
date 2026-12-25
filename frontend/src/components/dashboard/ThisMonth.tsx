import { Link } from "react-router-dom"
import { ChevronRight, ListChecks, ShieldCheck } from "lucide-react"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Amount } from "@/components/ui/data"
import { useActionPlan } from "@/hooks/usePortfolios"
import { useProtection } from "@/hooks/useProtection"

const MONTH = new Date().toLocaleDateString("en-IN", { month: "long" })

function Row({ to, icon: Icon, title, children }: { to: string; icon: typeof ListChecks; title: string; children: React.ReactNode }) {
    return (
        <li>
            <Link to={to} className="group flex items-start gap-3 rounded-lg px-4 py-3 transition-colors hover:bg-muted/50">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary"><Icon className="size-4" aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{title}</span>
                    <span className="block text-sm text-muted-foreground">{children}</span>
                </span>
                <ChevronRight className="mt-2 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </Link>
        </li>
    )
}

/** What to do this month: the plan's buys, sells and reviews, and the insurance gaps. */
export default function ThisMonth() {
    const plan = useActionPlan()
    const cover = useProtection()
    const steps = plan.data?.steps ?? []
    const buys = steps.filter(s => s.action === "buy")
    const sells = steps.filter(s => s.action === "sell")
    const s = cover.data?.strategy
    const gaps = s ? [s.life.gap, s.health.gap, s.parents_health?.gap ?? 0, s.critical_illness.gap, s.personal_accident.gap].filter(g => g > 0).length : 0

    return (
        <Panel id="this-month" info="From your monthly plan and insurance check. Tick items off on the Monthly plan page." title={`This month · ${MONTH}`} className="h-full">
            {plan.isLoading || cover.isLoading ? <PanelSkeleton rows={2} /> : (
                <ul className="pb-2">
                    <Row to="/plan" icon={ListChecks} title="Monthly plan">
                        {!plan.data?.monthly ? "Save what you invest each month to get a checklist."
                            : <>Buy <Amount value={buys.reduce((t, b) => t + (b.amount ?? 0), 0)} /> across {buys.length} {buys.length === 1 ? "holding" : "holdings"}
                                {sells.length > 0 && <>, trim {sells.length}</>}{plan.data.review_count > 0 && <>, look again at {plan.data.review_count}</>}.</>}
                    </Row>
                    <Row to="/insurance" icon={ShieldCheck} title="Insurance cover">
                        {!s ? "Check how much life and health cover your family needs."
                            : <span className="inline-flex flex-wrap items-center gap-2">
                                <Badge variant={s.score >= 65 ? "positive" : s.score < 40 ? "negative" : "warning"}>{s.score}/100</Badge>
                                {gaps === 0 ? "Covered" : `${gaps} ${gaps === 1 ? "gap" : "gaps"} to close`}
                            </span>}
                    </Row>
                </ul>
            )}
        </Panel>
    )
}
