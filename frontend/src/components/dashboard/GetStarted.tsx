import { useState } from "react"
import { Link } from "react-router-dom"
import { CheckCircle2, ChevronRight, Circle } from "lucide-react"
import Panel from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { useActionPlan, usePortfolios } from "@/hooks/usePortfolios"
import { useProtection } from "@/hooks/useProtection"
import { useUserProfile } from "@/hooks/useUserProfile"
import { cn } from "@/lib/utils"

const HIDE_KEY = "quantara-hide-get-started"

/** The four things that make Home useful, for someone new: shown until they're done or dismissed. */
export default function GetStarted() {
    const portfolios = usePortfolios()
    const profile = useUserProfile()
    const plan = useActionPlan()
    const cover = useProtection()
    const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY) === "1" } catch { return false } })

    // Wait for every answer, so a done step never flashes as to-do
    if (hidden || !portfolios.data || !profile.data || !plan.data || !cover.data) return null
    const steps = [
        { done: portfolios.data.length > 0, to: "/portfolios", title: "Add your holdings",
          detail: "Import your broker's holdings file, or your CAMS/KFintech statement for every mutual fund." },
        { done: !!profile.data.risk_level, to: "/account", title: "Set your risk level",
          detail: "Verdicts, ideas and your target mix are judged against it." },
        { done: plan.data.monthly != null, to: "/calculators", title: "Say what you invest each month",
          detail: "Your monthly plan splits it across your holdings, in ₹500 steps." },
        { done: !!cover.data.profile, to: "/insurance", title: "Check your insurance cover",
          detail: "What your family needs, what you hold, and what closing the gaps costs." },
    ]
    const done = steps.filter(s => s.done).length
    if (done === steps.length) return null
    const dismiss = () => { setHidden(true); try { localStorage.setItem(HIDE_KEY, "1") } catch { /* shows again next visit */ } }

    return (
        <Panel id="get-started" info="Each step unlocks more of Home. You can hide this card once you're done." title="Get started" description={`${done} of ${steps.length} done. Each one fills in more of Home.`}
            action={<Button variant="ghost" size="xs" onClick={dismiss}>Hide</Button>}>
            <ol className="grid gap-2 px-4 pb-4 sm:grid-cols-2">
                {steps.map(s => (
                    <li key={s.title}>
                        <Link to={s.to} className={cn("flex h-full items-start gap-3 rounded-lg border p-3 transition-colors hover:border-primary/50",
                            s.done ? "border-border/60 opacity-70" : "border-border bg-card")}>
                            {s.done
                                ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-q-risk-low" aria-label="Done" />
                                : <Circle className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-label="To do" />}
                            <span className="min-w-0 flex-1">
                                <span className={cn("block text-sm font-medium text-foreground", s.done && "line-through")}>{s.title}</span>
                                <span className="block text-xs text-muted-foreground">{s.detail}</span>
                            </span>
                            {!s.done && <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        </Link>
                    </li>
                ))}
            </ol>
        </Panel>
    )
}
