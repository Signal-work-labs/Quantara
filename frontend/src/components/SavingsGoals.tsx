import { useState } from "react"
import { ChevronDown, Pencil, Trash2 } from "lucide-react"
import GoalIdeas from "@/components/GoalIdeas"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Field, Input, InputGroup } from "@/components/ui/field"
import { Notice } from "@/components/ui/feedback"
import { Select } from "@/components/ui/select"
import { type SavingsGoal, useSaveSavingsGoals, useSavingsGoals } from "@/hooks/usePortfolios"
import { apiErrorDetail } from "@/lib/api"
import { inr, savingsGoalProgress } from "@/lib/calculators"
import { GOAL_KINDS, type GoalKind } from "@/lib/goalPlans"
import { cn } from "@/lib/utils"

const MAX_GOALS = 10
const today = () => new Date().toISOString().slice(0, 10)
const blank = { kind: "other" as GoalKind, name: "", target: "", by: "", set_aside: "0", monthly_now: "0", inflation: "6", return_pct: "12" }
type Form = typeof blank
const longDate = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString("en-IN", { month: "short", year: "numeric" })
const span = (months: number) => months >= 24 ? `${Math.round(months / 12)} years` : `${months} month${months === 1 ? "" : "s"}`

function Summary({ g }: { g: SavingsGoal }) {
    const { months, cost, projected, needed, onTrack } = savingsGoalProgress(g, today())
    const [open, setOpen] = useState(false)
    return (
        <>
            <p className={cn("text-xs font-medium", onTrack ? "text-q-risk-low" : "text-q-risk-high")}>{onTrack ? "On track" : "Behind"}</p>
            <p className="text-xs text-muted-foreground">
                {inr(g.target)} today costs about {inr(cost)} by {longDate(g.by)}{months > 0 && `, in ${span(months)}`}.{" "}
                {needed === 0 ? `What you've set aside (${inr(g.set_aside)}) gets there on its own.`
                    : !Number.isFinite(needed) ? `It's due now: ${inr(cost - g.set_aside)} short.`
                    : onTrack ? `At ${inr(g.monthly_now)} a month you'd have about ${inr(projected)}.`
                    : `At ${inr(g.monthly_now)} a month you'd have about ${inr(projected)}. Investing ${inr(needed)} a month gets you there.`}
            </p>
            <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
                className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                Where to invest for it <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden="true" />
            </button>
            {open && <GoalIdeas kind={g.kind} months={months} />}
        </>
    )
}

/** On the Calculators page: goals other than retirement (a house, education, a car), each with what's already set aside
 *  for it, which retirement then doesn't count. */
export default function SavingsGoals() {
    const { data, isLoading, isError, refetch } = useSavingsGoals()
    const save = useSaveSavingsGoals()
    const goals = Array.isArray(data?.goals) ? data.goals : []
    const [form, setForm] = useState<Form>(blank)
    const [editing, setEditing] = useState<number | null>(null)  // index into goals, null: adding
    const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [k]: e.target.value }))
    const reset = () => { setEditing(null); setForm(blank) }
    const edit = (i: number) => {
        const g = goals[i]
        setEditing(i)
        setForm({ kind: g.kind ?? "other", name: g.name, target: String(g.target), by: g.by, set_aside: String(g.set_aside), monthly_now: String(g.monthly_now),
            inflation: String(g.inflation), return_pct: String(g.return_pct) })
    }
    const submit = (e: React.FormEvent) => {
        e.preventDefault()
        const goal: SavingsGoal = { kind: form.kind, name: form.name.trim(), target: Number(form.target), by: form.by, set_aside: Number(form.set_aside || 0),
            monthly_now: Number(form.monthly_now || 0), inflation: Number(form.inflation), return_pct: Number(form.return_pct) }
        save.mutate(editing === null ? [...goals, goal] : goals.map((g, i) => i === editing ? goal : g), { onSuccess: reset })
    }
    const setAside = goals.reduce((sum, g) => sum + g.set_aside, 0)

    return (
        <Panel id="savings-goals" info="Money you set aside for a goal isn't counted toward retirement. Each goal's cost is grown by the inflation rate you set (6% unless you change it) to the year you need it. Money needed within 3 years gets a more cautious mix, because it can't wait out a market fall." title="Your goals"
            description="A house, education, an emergency fund: what each costs, when you need it, and where to keep the money.">
            {isLoading ? <PanelSkeleton rows={2} /> : (
                <div className="p-4 space-y-4">
                    {isError && <Notice tone="error" onRetry={() => void refetch()}>Couldn't load your goals.</Notice>}
                    {goals.length > 0 && (
                        <ul className="divide-y divide-border -mx-4 border-y border-border">
                            {goals.map((g, i) => (
                                <li key={`${g.name}-${i}`} className="px-4 py-3 flex items-start justify-between gap-3">
                                    <div className="space-y-0.5 min-w-0">
                                        <p className="text-sm font-medium text-foreground">{g.name}</p>
                                        <Summary g={g} />
                                    </div>
                                    <div className="shrink-0 whitespace-nowrap">
                                        <Button variant="ghost" size="icon-sm" onClick={() => edit(i)} aria-label={`Edit ${g.name}`}><Pencil aria-hidden="true" /></Button>
                                        <Button variant="ghost" size="icon-sm" disabled={save.isPending} onClick={() => save.mutate(goals.filter((_, j) => j !== i))}
                                            aria-label={`Delete ${g.name}`}><Trash2 aria-hidden="true" /></Button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                    {setAside > 0 && <p className="text-xs text-muted-foreground">{inr(setAside)} set aside across your goals; the Retirement calculator counts your holdings without it.</p>}
                    {(editing !== null || goals.length < MAX_GOALS) ? (
                        <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-3" aria-label={editing === null ? "Add a goal" : "Edit goal"}>
                            <Field label="Kind of goal">
                                <Select value={form.kind} onValueChange={kind => setForm(f => ({ ...f, kind }))}
                                    options={GOAL_KINDS.map(k => ({ value: k.value, label: k.label }))} />
                            </Field>
                            <Field label="Goal"><Input required maxLength={60} placeholder={`e.g. ${GOAL_KINDS.find(k => k.value === form.kind)?.example}`} value={form.name} onChange={set("name")} /></Field>
                            <Field label="Need it by"><Input type="date" required min={today()} value={form.by} onChange={set("by")} /></Field>
                            <Field label="Costs today"><InputGroup prefix="₹" type="number" inputMode="decimal" min={1} step="any" required value={form.target} onChange={set("target")} /></Field>
                            <Field label="Already set aside"><InputGroup prefix="₹" type="number" inputMode="decimal" min={0} step="any" value={form.set_aside} onChange={set("set_aside")} /></Field>
                            <Field label="You invest for it each month"><InputGroup prefix="₹" type="number" inputMode="decimal" min={0} step="any" value={form.monthly_now} onChange={set("monthly_now")} /></Field>
                            <div className="grid grid-cols-2 gap-3">
                                <Field label="Price rise a year"><InputGroup suffix="%" type="number" inputMode="decimal" min={0} max={30} step="any" required value={form.inflation} onChange={set("inflation")} /></Field>
                                <Field label="Return a year"><InputGroup suffix="%" type="number" inputMode="decimal" min={0} max={50} step="any" required value={form.return_pct} onChange={set("return_pct")} /></Field>
                            </div>
                            <div className="sm:col-span-2 flex items-center gap-2">
                                <Button type="submit" size="sm" loading={save.isPending}>{editing === null ? "Add goal" : "Save goal"}</Button>
                                {editing !== null && <Button type="button" variant="ghost" size="sm" onClick={reset}>Cancel</Button>}
                            </div>
                        </form>
                    ) : <p className="text-xs text-muted-foreground">That's the most goals you can keep ({MAX_GOALS}).</p>}
                    {save.isError && <p role="alert" className="text-xs text-q-risk-high">{apiErrorDetail(save.error) ?? "Couldn't save your goals."}</p>}
                    <p className="text-xs text-muted-foreground border-t border-border pt-3">
                        Projections assume a steady return and price rise; real ones vary. For a goal under 3 years away, safer debt funds or deposits usually suit better than shares.
                    </p>
                </div>
            )}
        </Panel>
    )
}
