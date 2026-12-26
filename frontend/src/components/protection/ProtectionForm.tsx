import { useState, type ReactNode } from "react"
import { Plus, Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Notice } from "@/components/ui/feedback"
import { Field, Input, Textarea } from "@/components/ui/field"
import { Select } from "@/components/ui/select"
import { applyDraft, CITY_TIERS, HEALTH_CONDITIONS, useDescribe, type Dependent, type ProfileDraft, type ProtectionProfile } from "@/hooks/useProtection"

const RISKS = { Tobacco: "I use tobacco", "Adventure hobbies": "Risky hobbies (diving, climbing, racing…)", "Frequent international travel": "I travel abroad often" } as const
const BENEFITS = {
    "Group Term Life": "Life cover from my employer", "Group Health": "Health cover from my employer",
    "Critical Illness": "Critical illness cover from my employer", "Accident Cover": "Accident cover from my employer",
} as const

/** Describe the household in your own words; the AI fills the form for you to check. Nothing is saved until you do. */
function Describe({ onDraft }: { onDraft: (d: ProfileDraft) => void }) {
    const [text, setText] = useState("")
    const run = useDescribe()
    return (
        <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
            <Field label={<span className="inline-flex items-center gap-1.5 font-semibold"><Sparkles className="size-4 text-primary" aria-hidden="true" />Or describe your household</span>}>
                <Textarea id="describe" value={text} onChange={e => setText(e.target.value)} maxLength={2000} rows={3}
                    placeholder="e.g. I'm 34, earn 18L a year in Pune, married, wife doesn't work, one son of 3. Home loan of 45L, EMI 42k. I have a 1 Cr term plan and 5L health cover." />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" size="sm" disabled={text.trim().length < 10} loading={run.isPending} onClick={() => run.mutate(text.trim(), { onSuccess: onDraft })}>
                    <Sparkles aria-hidden="true" />{run.isPending ? "Reading…" : "Fill the form"}
                </Button>
                <span className="text-xs text-muted-foreground">{text.trim().length < 10 ? "Write a sentence or two about your household to use this." : "English, Hindi or Hinglish. Check every field before saving."}</span>
            </div>
            {run.isError && <Notice tone="error">Couldn't read that right now; fill the form below instead.</Notice>}
        </div>
    )
}

function Fields({ legend, hint, children }: { legend: string; hint?: string; children: ReactNode }) {
    return (
        <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-foreground">{legend}</legend>
            {hint && <p className="-mt-2 text-xs text-muted-foreground">{hint}</p>}
            <div className="grid gap-3 sm:grid-cols-2">{children}</div>
        </fieldset>
    )
}

function Num({ label, value, onChange, hint, min = 0, max }: { label: string; value: number; onChange: (n: number) => void; hint?: string; min?: number; max?: number }) {
    return (
        <Field label={label} hint={hint}>
            <Input type="number" inputMode="numeric" min={min} max={max} step="any" value={value || ""} placeholder="0"
                onChange={e => onChange(Math.max(min, Number(e.target.value) || 0))} />
        </Field>
    )
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
    return (
        <Checkbox label={label} checked={checked} onCheckedChange={onChange} />
    )
}

const toggle = (list: string[], item: string, on: boolean) => (on ? [...list, item] : list.filter(x => x !== item))

export default function ProtectionForm({ start, onSave, onCancel, saving, error }: {
    start: ProtectionProfile; onSave: (p: ProtectionProfile) => void; onCancel?: () => void; saving: boolean; error?: string
}) {
    const [p, setP] = useState(start)
    const [notes, setNotes] = useState<string[]>([])
    const set = <K extends keyof ProtectionProfile>(k: K) => (v: ProtectionProfile[K]) => setP(prev => ({ ...prev, [k]: v }))
    const setDependent = (i: number, d: Partial<Dependent>) =>
        set("dependent_details")(p.dependent_details.map((x, j) => (j === i ? { ...x, ...d } : x)))

    return (
        <div className="space-y-6 p-4">
        <Describe onDraft={d => { setP(prev => applyDraft(prev, d)); setNotes(d.notes) }} />
        {notes.length > 0 && <ul role="status" className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{notes.map(n => <li key={n}>{n}</li>)}</ul>}
        <form className="space-y-6" onSubmit={e => { e.preventDefault(); onSave({ ...p, dependents: p.dependent_details.length }) }}>
            <Fields legend="You">
                <Num label="Age" value={p.age} onChange={set("age")} min={18} max={80} />
                <Field label="City">
                    <Select value={p.city_tier} onValueChange={set("city_tier")} options={CITY_TIERS.map(t => ({ value: t, label: t }))} />
                </Field>
                <Field label="Married?">
                    <Select value={p.marital_status} onValueChange={set("marital_status")} options={[{ value: "Single", label: "No" }, { value: "Married", label: "Yes" }]} />
                </Field>
                <Field label="Occupation">
                    <Input value={p.occupation} maxLength={100} onChange={e => set("occupation")(e.target.value)} placeholder="e.g. Software engineer" />
                </Field>
                {p.marital_status === "Married" && <>
                    <Num label="Partner's income" hint="₹ a year, 0 if none" value={p.spouse_income} onChange={set("spouse_income")} />
                    <Num label="Partner's age" value={p.spouse_age} onChange={set("spouse_age")} max={120} />
                </>}
            </Fields>

            <fieldset className="space-y-3">
                <legend className="text-sm font-semibold text-foreground">Who depends on your income</legend>
                <p className="-mt-2 text-xs text-muted-foreground">Children, parents or siblings you support. A partner without income is counted automatically.</p>
                {p.dependent_details.map((d, i) => (
                    <div key={i} className="flex items-end gap-2">
                        <Field label="Relation" className="flex-1">
                            <Select value={d.relation} onValueChange={relation => setDependent(i, { relation })}
                                options={[{ value: "child", label: "Child" }, { value: "parent", label: "Parent" }, { value: "sibling", label: "Sibling" }]} />
                        </Field>
                        <div className="w-28"><Num label="Age" value={d.age} onChange={age => setDependent(i, { age })} max={120} /></div>
                        <Button variant="outline" size="icon" aria-label={`Remove ${d.relation} aged ${d.age}`} onClick={() => set("dependent_details")(p.dependent_details.filter((_, j) => j !== i))}>
                            <X aria-hidden="true" />
                        </Button>
                    </div>
                ))}
                <Button variant="outline" size="sm" onClick={() => set("dependent_details")([...p.dependent_details, { relation: "child", age: 0 }])}>
                    <Plus aria-hidden="true" />Add someone
                </Button>
            </fieldset>

            <Fields legend="Money" hint="Before tax, in rupees.">
                <Num label="Your income" hint="a year" value={p.income} onChange={set("income")} />
                <Num label="Household expenses" hint="a month" value={p.monthly_expenses} onChange={set("monthly_expenses")} />
                <Num label="Savings and investments" hint="FDs, funds, stocks" value={p.liquid_savings} onChange={set("liquid_savings")} />
                <Num label="Home loan left" value={p.home_loan} onChange={set("home_loan")} />
                <Num label="Other loans left" value={p.other_loans} onChange={set("other_loans")} />
                <Num label="Loan EMIs" hint="all loans, a month" value={p.loan_emi} onChange={set("loan_emi")} />
            </Fields>

            <Fields legend="Cover you already have" hint="Your own policies only: cover from an employer ends with the job, so it isn't counted.">
                <Num label="Term life cover" value={p.existing_life_cover} onChange={set("existing_life_cover")} />
                <Num label="Family health cover" value={p.existing_health_cover} onChange={set("existing_health_cover")} />
                <Num label="Critical illness cover" value={p.existing_ci_cover} onChange={set("existing_ci_cover")} />
                <Num label="Accident & disability cover" value={p.existing_pa_cover} onChange={set("existing_pa_cover")} />
                {p.dependent_details.some(d => d.relation === "parent") &&
                    <Num label="Your parents' health cover" value={p.parents_health_cover} onChange={set("parents_health_cover")} />}
                <div className="space-y-2 sm:col-span-2">
                    {Object.entries(BENEFITS).map(([k, label]) =>
                        <Check key={k} label={label} checked={p.employer_benefits.includes(k)} onChange={on => set("employer_benefits")(toggle(p.employer_benefits, k, on))} />)}
                </div>
            </Fields>

            <Fields legend="Health" hint="Insurers price and accept cover on these; declaring them now avoids rejected claims later.">
                <div className="grid gap-2 sm:col-span-2 sm:grid-cols-2">
                    {Object.entries(HEALTH_CONDITIONS).map(([k, label]) =>
                        <Check key={k} label={label} checked={p.health_conditions.includes(k as keyof typeof HEALTH_CONDITIONS)}
                            onChange={on => set("health_conditions")(toggle(p.health_conditions, k, on) as ProtectionProfile["health_conditions"])} />)}
                    {Object.entries(RISKS).map(([k, label]) =>
                        <Check key={k} label={label} checked={p.lifestyle_risks.includes(k)} onChange={on => set("lifestyle_risks")(toggle(p.lifestyle_risks, k, on))} />)}
                </div>
                <Num label="Height" hint="cm, optional" value={p.height_cm} onChange={set("height_cm")} max={260} />
                <Num label="Weight" hint="kg, optional" value={p.weight_kg} onChange={set("weight_kg")} max={400} />
            </Fields>

            {error && <Notice tone="error">{error}</Notice>}
            <div className="flex gap-2">
                <Button type="submit" loading={saving}>{saving ? "Working it out…" : "Work out my cover"}</Button>
                {onCancel && <Button variant="outline" onClick={onCancel}>Cancel</Button>}
            </div>
        </form>
        </div>
    )
}
