import { cn } from "@/lib/utils"

export interface ScoreArea {
    name: string
    grade: "Strong" | "Average" | "Weak" | "No data"
    inputs: { label: string; value: number | null; points: number | null; state: "used" | "missing" | "stale" }[]
}

const GRADE_TONE: Record<ScoreArea["grade"], string> = {
    Strong: "text-q-risk-low border-q-risk-low/40 bg-q-risk-low/10",
    Average: "text-q-warning border-q-warning/40 bg-q-warning/10",
    Weak: "text-q-risk-high border-q-risk-high/40 bg-q-risk-high/10",
    "No data": "text-muted-foreground border-border bg-muted/30",
}

const unit = (label: string) => label === "Promoter stake change" ? " pp" : ["Debt / equity", "Price / earnings"].includes(label) ? "×" : "%"

/** The verdict's numbers by area, each graded from the points it earned: what's good about the stock, at a glance. */
export default function Scorecard({ areas }: { areas: ScoreArea[] }) {
    return (
        <div className="mt-4">
            <h3 className="text-sm font-medium text-foreground">Scorecard</h3>
            <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                {areas.map(area => {
                    const known = area.inputs.filter(i => i.state === "used" && i.value != null)
                    return (
                        <li key={area.name} className={cn("rounded-lg border p-2", GRADE_TONE[area.grade] ?? GRADE_TONE["No data"])}>
                            <div className="text-[11px] font-medium text-muted-foreground">{area.name}</div>
                            <div className="text-sm font-semibold">{area.grade}</div>
                            {known.length > 0 && (
                                <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                                    {known.map(i => (
                                        <li key={i.label} className="flex justify-between gap-2">
                                            <span className="truncate">{i.label}</span>
                                            <span className="shrink-0 tabular-nums">{i.value!.toLocaleString("en-IN", { maximumFractionDigits: 1 })}{unit(i.label)}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </li>
                    )
                })}
            </ul>
            <p className="mt-1 text-[11px] text-muted-foreground">
                Graded from the points each number earns in the score: above zero is Strong, below zero is Weak. It describes the numbers and doesn't predict the price.
            </p>
        </div>
    )
}
