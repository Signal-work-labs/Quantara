import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import PageHeader from "@/components/PageHeader"
import Panel from "@/components/Panel"
import RetirementGoal from "@/components/RetirementGoal"
import RetirementSip from "@/components/RetirementSip"
import SavingsGoals from "@/components/SavingsGoals"
import { useRetirementGoal } from "@/hooks/usePortfolios"
import { CALCULATORS, calculate, fromGoal, goalProgress, retirement } from "@/lib/calculators"
import { cn } from "@/lib/utils"
import { Field, Input } from "@/components/ui/field"
import { Segmented } from "@/components/ui/tabs"

export default function Calculators() {
    const [params] = useSearchParams()
    const asked = params.get("tab") // e.g. ?tab=goals from the monthly plan
    const known = (id: string | null): id is string => id === "goals" || CALCULATORS.some(c => c.id === id)
    const [activeId, setActiveId] = useState(known(asked) ? asked : CALCULATORS[0].id)
    const [seen, setSeen] = useState(asked)
    if (asked !== seen) { // a link to another tab while already on this page
        setSeen(asked)
        if (known(asked)) setActiveId(asked)
    }
    const [drafts, setDrafts] = useState<Record<string, string>>({})
    const calc = CALCULATORS.find(c => c.id === activeId) ?? CALCULATORS[0]
    const progress = useRetirementGoal()
    const saved = progress.data?.goal ?? null
    const goalValues: Record<string, number> = calc.id === "retirement" && saved ? fromGoal(saved) : {}

    // a saved goal fills the Retirement fields until you edit them
    const text = (key: string, initial: number) => drafts[`${calc.id}.${key}`] ?? String(goalValues[key] ?? initial)
    const values = Object.fromEntries(calc.fields.map(f => [f.key, text(f.key, f.initial).trim() === "" ? NaN : Number(text(f.key, f.initial))]))
    const results = calculate(calc, values)
    const invested = progress.data?.invested
    // With your holdings known, the SIP to place is what still closes the gap (or what you already invest, if more)
    const sip = calc.id !== "retirement" || !results ? 0
        : invested === undefined ? retirement(values).sip : Math.max(goalProgress(values, invested).needed, values.monthlyNow)

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
            <PageHeader info="Projections compound at the fixed yearly rate you enter. Real returns vary year to year, so treat results as a rough guide." title="Calculators" description="SIP, lump sum, retirement, your other goals and tax. Projections assume a constant rate; actual returns will vary. Tax results are estimates, not tax advice." />
            <Segmented label="Calculator" value={activeId} onValueChange={setActiveId}
                items={[...CALCULATORS.map(c => ({ value: c.id, label: c.name })), { value: "goals", label: "Goals" }]} className="flex-wrap" />
            {activeId === "goals" ? <div className="max-w-4xl"><SavingsGoals /></div> : <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl">
                <Panel id="calc-inputs" title={calc.name}>
                    <div className="p-4 space-y-4">
                        {calc.fields.map(f => (
                            <Field key={f.key} label={f.label}>
                                <Input type="number" inputMode="decimal" min={0} step="any" value={text(f.key, f.initial)}
                                    onChange={e => setDrafts(d => ({ ...d, [`${calc.id}.${f.key}`]: e.target.value }))} />
                            </Field>
                        ))}
                    </div>
                </Panel>
                <Panel id="calc-result" title="Result">
                    <div className="p-4 space-y-4" aria-live="polite">
                        {results ? results.map((r, i) => (
                            <div key={r.label}>
                                <p className="text-sm text-muted-foreground">{r.label}</p>
                                <p className={cn("tabular-nums font-semibold text-foreground", i === 0 ? "text-3xl" : "text-lg")}>{r.value}</p>
                            </div>
                        )) : <p className="text-sm text-muted-foreground">Enter valid values to see the result.</p>}
                        {calc.note && <p className="text-xs text-muted-foreground border-t border-border pt-3">{calc.note}</p>}
                    </div>
                </Panel>
            </div>
            {calc.id === "retirement" && results && (
                <div className="max-w-4xl space-y-6">
                    {invested !== undefined && <RetirementGoal values={values} invested={invested} setAside={progress.data?.set_aside ?? 0} saved={saved} />}
                    {Math.round(sip) > 0 && <RetirementSip monthly={Math.round(sip)} years={values.retireAge - values.age} />}
                </div>
            )}
            </>}
        </div>
    )
}
