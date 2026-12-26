import type { ReactNode } from "react"
import { RetryButton, SkeletonRows } from "@/components/ui/feedback"
import { InfoTip } from "@/components/ui/info"
import { cn } from "@/lib/utils"

/** A titled section: the one card style pages use, so sections look and read alike. */
export default function Panel({ id, title, description, info, action, children, className }: {
    id: string // heading id, for aria-labelledby
    title: string
    description?: ReactNode
    info?: ReactNode // details behind an (i): how it is worked out, where the data comes from
    action?: ReactNode
    children: ReactNode
    className?: string
}) {
    return (
        <section aria-labelledby={id} className={cn("rounded-xl border border-border bg-card shadow-sm", className)}>
            <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4 pb-1">
                <div className="min-w-0">
                    <div className="flex items-center gap-1"><h2 id={id} className="text-base font-semibold text-foreground">{title}</h2>{info && <InfoTip about={title}>{info}</InfoTip>}</div>
                    {description && <p className="text-xs leading-relaxed text-muted-foreground mt-0.5">{description}</p>}
                </div>
                {action}
            </div>
            {children}
        </section>
    )
}

/** Loading rows that keep the section's shape. */
export function PanelSkeleton({ rows = 3 }: { rows?: number }) {
    return <SkeletonRows rows={rows} />
}

/** A short message in place of content: empty, or failed. With `onRetry`, a failure offers to load it again. */
export function PanelMessage({ children, alert = false, onRetry }: { children: ReactNode; alert?: boolean; onRetry?: () => void }) {
    const text = <p role={alert ? "alert" : undefined} className={cn("text-sm", alert ? "text-q-risk-high" : "text-muted-foreground")}>{children}</p>
    if (!onRetry) return <div className="px-4 py-4">{text}</div>
    return (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
            {text}<RetryButton onRetry={onRetry} />
        </div>
    )
}
