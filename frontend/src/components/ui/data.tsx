import type { ReactNode } from "react"
import { ArrowDownRight, ArrowUpRight } from "lucide-react"
import { InfoTip } from "@/components/ui/info"
import { money, pct } from "@/lib/money"
import { cn } from "@/lib/utils"

type Currency = "INR" | "USD"
const TONE = (v: number | null | undefined) => (!v ? "text-muted-foreground" : v > 0 ? "text-q-risk-low" : "text-q-risk-high")

/** A money amount in the app's one format (Indian grouping for rupees; paise dropped from a lakh up). `signed` shows +
 *  and colours it as a gain or loss; plain amounts stay in the text colour. */
export function Amount({ value, currency = "INR", signed = false, className }: { value: number | null | undefined; currency?: Currency; signed?: boolean; className?: string }) {
    return <span className={cn("tabular-nums", signed && TONE(value), className)}>{money(value, currency, signed)}</span>
}

/** A percentage change: green up, red down, with an arrow when `arrow` (colour is never the only signal). */
export function Change({ value, arrow = false, className }: { value: number | null | undefined; arrow?: boolean; className?: string }) {
    const Icon = value && value > 0 ? ArrowUpRight : ArrowDownRight
    return (
        <span className={cn("inline-flex items-center gap-0.5 tabular-nums", TONE(value), className)}>
            {arrow && value ? <Icon className="size-3.5" aria-hidden="true" /> : null}{pct(value)}
        </span>
    )
}

/** A labelled figure: "Value now ₹1,03,481", with an optional line under it. */
export function Stat({ label, value, sub, info, size = "md", className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; info?: ReactNode; size?: "sm" | "md" | "lg"; className?: string }) {
    return (
        <div className={cn("min-w-0", className)}>
            <p className="flex items-center gap-0.5 text-xs font-medium text-muted-foreground">{label}{info && <InfoTip about={typeof label === "string" ? label : "this figure"}>{info}</InfoTip>}</p>
            <p className={cn("mt-1 font-semibold tracking-tight tabular-nums text-foreground", size === "lg" ? "text-3xl md:text-4xl" : size === "md" ? "text-xl" : "text-base")}>{value}</p>
            {sub && <div className="mt-0.5 text-sm">{sub}</div>}
        </div>
    )
}
