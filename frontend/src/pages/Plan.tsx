import { useState } from "react"
import { Link } from "react-router-dom"
import AdviceNotice from "@/components/AdviceNotice"
import GoalIdeas from "@/components/GoalIdeas"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Notice } from "@/components/ui/feedback"
import { Field, InputGroup } from "@/components/ui/field"
import { useActionPlan, type PlanStep } from "@/hooks/usePortfolios"
import { fundName } from "@/lib/format"
import { money } from "@/lib/money"
import { cn } from "@/lib/utils"
import { DONE_KEY, loadDone } from "@/lib/planTicks"

const NOW = Date.now()
const monthsUntil = (iso: string) => Math.max(0, Math.round((Date.parse(`${iso}T00:00`) - NOW) / 2_629_800_000))  // 30.4375 days
const MONTH = new Date().toLocaleDateString("en-IN", { month: "long", year: "numeric" })

const SECTIONS = [
    { action: "buy", title: "Buy", empty: "Nothing to buy: enter what you invest this month above." },
    { action: "sell", title: "Sell", empty: "Nothing to sell: no company is over your limit." },
    { action: "review", title: "Look again", empty: "Nothing to look at again: everything keeps up with its peers." },
] as const

function Step({ s, done, onToggle }: { s: PlanStep; done: boolean; onToggle: () => void }) {
    const id = `step-${s.action}-${s.code}`
    const name = s.kind === "fund" ? fundName(s.name) : s.name
    return (
        <li className="py-2.5">
            <Checkbox id={id} checked={done} onCheckedChange={onToggle} className={cn("w-full", done && "[&_*]:text-muted-foreground line-through")}
                label={<span className="flex justify-between gap-3">
                    <span className="font-medium text-foreground">
                        {s.kind === "stock" ? <Link to={`/research/${s.code}`} className="hover:underline">{name}</Link> : name}
                    </span>
                    {s.amount != null && <span className="shrink-0 tabular-nums font-medium">{money(s.amount, "INR")}</span>}
                </span>}
                description={<>{s.why}{s.where.length ? ` · in ${s.where.join(", ")}` : s.action === "buy" ? " · new" : ""}</>} />
        </li>
    )
}

/** This month's checklist: what to buy with the SIP, what to trim, what to look at again. You place the orders. */
export default function Plan() {
    const [draft, setDraft] = useState("")
    const [monthly, setMonthly] = useState<number | undefined>()
    const [done, setDone] = useState<string[]>(loadDone)
    const { data, isLoading, isError } = useActionPlan(monthly)
    const steps = data?.steps ?? []
    const toggle = (key: string) => setDone(d => {
        const next = d.includes(key) ? d.filter(k => k !== key) : [...d, key]
        try { localStorage.setItem(DONE_KEY, JSON.stringify(next)) } catch { /* private window: ticks just don't persist */ }
        return next
    })

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
            <PageHeader info="New money is split to bring your mix towards your target, skipping holdings that trail their peers. Quantara never places orders." title="Monthly plan" description={`What to do in ${MONTH}, across every portfolio. Quantara doesn't place orders: tick each one off as you do it in Kite, Coin or Groww. It also arrives on Slack at the start of each month.`} />
            <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); const n = Number(draft); setMonthly(n > 0 ? n : undefined) }}>
                <Field label="Investing this month (₹)" className="w-48">
                    <InputGroup prefix="₹" type="number" inputMode="numeric" min={1} value={draft} onChange={e => setDraft(e.target.value)}
                        placeholder={data?.monthly ? String(data.monthly) : "e.g. 20000"} />
                </Field>
                <Button type="submit" variant="outline">Update plan</Button>
                {!data?.monthly && !monthly && (
                    <p className="w-full text-xs text-muted-foreground">
                        Or save it once in <Link to="/calculators" className="underline">Calculators, Retirement</Link> and the plan (and the Slack message) uses it every month.
                    </p>
                )}
            </form>
            {isLoading ? <Panel id="plan" title="This month"><PanelSkeleton rows={5} /></Panel>
                : isError || !data ? <Notice tone="error">Couldn't work out this month's plan.</Notice>
                : SECTIONS.map(sec => {
                    const rows = steps.filter(s => s.action === sec.action)
                    const total = rows.reduce((t, s) => t + (s.amount ?? 0), 0)
                    return (
                        <Panel key={sec.action} id={`plan-${sec.action}`} title={sec.title}
                            description={sec.action === "buy" && data.monthly ? `${money(data.monthly, "INR")} SIP, aimed at ${data.basis}.`
                                : sec.action === "review" && data.review_count > rows.length ? `The ${rows.length} most pressing of ${data.review_count}: rated Avoid and behind their peers first. The rest are in the balance check and laggards on the Portfolios page.`
                                : undefined}
                            action={total > 0 ? <Badge className="text-sm tabular-nums">{money(total, "INR")}</Badge> : undefined}>
                            {rows.length ? (
                                <ul className="px-4 pb-2 divide-y divide-border/60">
                                    {rows.map(s => {
                                        const key = `${s.action}:${s.code}`
                                        return <Step key={key} s={s} done={done.includes(key)} onToggle={() => toggle(key)} />
                                    })}
                                </ul>
                            ) : <p className="px-4 pb-4 text-sm text-muted-foreground">{sec.empty}</p>}
                        </Panel>
                    )
                })}
            {(data?.goals?.length ?? 0) > 0 && (
                <Panel id="plan-goals" info="Each goal's monthly amount is what reaches its cost by its date at the return you set." title="Your other goals" description="Each needs its own monthly amount on top of the SIP above."
                    action={<Link to="/calculators?tab=goals" className="text-xs underline">Edit goals</Link>}>
                    <ul className="px-4 pb-2 divide-y divide-border/60">
                        {data!.goals.map(g => (
                            <li key={g.name} className="py-2.5 text-sm">
                                <div className="flex justify-between gap-3">
                                <span>
                                    <span className="font-medium">{g.name}</span>
                                    <span className="block text-xs text-muted-foreground">
                                        {money(g.cost, "INR")} by {new Date(`${g.by}T00:00`).toLocaleDateString("en-IN", { month: "short", year: "numeric" })} · now {money(g.monthly_now, "INR")} a month
                                    </span>
                                </span>
                                <span className={cn("shrink-0 text-right font-medium", g.on_track ? "text-q-risk-low" : "text-q-risk-high")}>
                                    {g.on_track ? "On track" : g.monthly_needed == null ? "Date passed" : `Behind: ${money(g.monthly_needed, "INR")} a month`}
                                </span>
                                </div>
                                <GoalIdeas kind={g.kind} months={monthsUntil(g.by)} />
                            </li>
                        ))}
                    </ul>
                </Panel>
            )}
            <AdviceNotice />
        </div>
    )
}
