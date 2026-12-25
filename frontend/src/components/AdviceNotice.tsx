import { Info } from "lucide-react"
import { cn } from "@/lib/utils"

/** Shown wherever the app ranks or analyses securities. */
export default function AdviceNotice({ className }: { className?: string }) {
    return (
        <p role="note" className={cn("flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground", className)}>
            <Info className="size-3 shrink-0 mt-px" aria-hidden="true" />
            <span>
                Research, not investment advice. Scores are model estimates; past returns don't predict future ones.
            </span>
        </p>
    )
}
