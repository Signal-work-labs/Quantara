import Panel from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { useSaveRetirementGoal, type RetirementGoal as Goal } from "@/hooks/usePortfolios"
import { goalProgress, inr, toGoal } from "@/lib/calculators"
import { cn } from "@/lib/utils"

/** Under the Retirement calculator: whether what you hold today plus the SIP you do now reaches the corpus, and the
 *  SIP that would. */
export default function RetirementGoal({ values, invested, setAside, saved }: { values: Record<string, number>; invested: number; setAside: number; saved: Goal | null }) {
    const save = useSaveRetirementGoal()
    const { corpus, projected, needed, onTrack } = goalProgress(values, invested)
    const at = `at ${values.retireAge}`
    return (
        <Panel id="retirement-goal" info="Your money today and your monthly SIP grow at the return you set, compared with the amount needed at retirement in that year's money." title="Your progress"
            description={`Counting ${inr(invested)} you hold across your portfolios today${setAside > 0 ? ` (leaving out ${inr(setAside)} set aside for your other goals)` : ""}, growing at ${values.preReturn}% a year.`}>
            <div className="p-4 space-y-3 text-sm">
                <p className={cn("font-medium", onTrack ? "text-q-risk-low" : "text-q-risk-high")}>{onTrack ? "On track" : "Behind"}</p>
                <p>
                    {needed === 0 ? `What you hold today gets there on its own: about ${inr(projected)} ${at}, against ${inr(corpus)} needed.`
                        : onTrack ? `At ${inr(values.monthlyNow)} a month you'd have about ${inr(projected)} ${at}, against ${inr(corpus)} needed.`
                        : `At ${inr(values.monthlyNow)} a month you'd have about ${inr(projected)} ${at}, ${inr(corpus - projected)} short of ${inr(corpus)}. `
                            + `Investing ${inr(needed)} a month gets you there, ${inr(needed - values.monthlyNow)} more than now.`}
                </p>
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate(toGoal(values))}>
                        {saved ? "Update my goal" : "Save as my goal"}
                    </Button>
                    {saved && <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>Forget goal</Button>}
                    <span className="text-xs text-muted-foreground" aria-live="polite">
                        {save.isError ? "Couldn't save the goal." : saved?.saved_on ? `Saved on ${new Date(`${saved.saved_on}T00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}; your age moves on by itself.` : "Save it to see these figures each time you come back."}
                    </span>
                </div>
            </div>
        </Panel>
    )
}
