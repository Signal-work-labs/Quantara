import type { ComponentType, ReactNode } from "react"
import { AlertTriangle, CheckCircle2, Info, RotateCw, X, XCircle } from "lucide-react"
import { cn } from "@/lib/utils"

const TONES = {
    info: { icon: Info, box: "border-primary/25 bg-primary/5", icon_: "text-primary" },
    warning: { icon: AlertTriangle, box: "border-q-warning/30 bg-q-warning/5", icon_: "text-q-warning" },
    error: { icon: XCircle, box: "border-q-risk-high/30 bg-q-risk-high/5", icon_: "text-q-risk-high" },
    success: { icon: CheckCircle2, box: "border-q-risk-low/30 bg-q-risk-low/5", icon_: "text-q-risk-low" },
} as const

/** "Try again" for something that failed to load. */
export function RetryButton({ onRetry }: { onRetry: () => void }) {
    return (
        <button type="button" onClick={onRetry}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <RotateCw className="size-3.5" aria-hidden="true" />Try again
        </button>
    )
}

/** A message in the page flow: info, warning, error or success. Errors are announced (role="alert").
 *  `onRetry` adds a "Try again" button (in place of `action`). */
export function Notice({ tone = "info", title, children, action, onRetry, onDismiss, className, role }: {
    tone?: keyof typeof TONES; title?: ReactNode; children?: ReactNode; action?: ReactNode; onRetry?: () => void; onDismiss?: () => void; className?: string
    /** Defaults to alert for errors and status otherwise; "note" for static remarks that needn't be announced. */
    role?: "alert" | "status" | "note"
}) {
    const t = TONES[tone]
    return (
        <div role={role ?? (tone === "error" ? "alert" : "status")} className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm", t.box, className)}>
            <t.icon className={cn("mt-0.5 size-4 shrink-0", t.icon_)} aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-0.5">
                {title && <p className="font-medium text-foreground">{title}</p>}
                {children && <div className="text-muted-foreground [&_a]:text-primary [&_a]:underline-offset-2 hover:[&_a]:underline">{children}</div>}
            </div>
            {(action || onRetry) && <div className="shrink-0">{action ?? (onRetry && <RetryButton onRetry={onRetry} />)}</div>}
            {onDismiss && (
                <button type="button" onClick={onDismiss} aria-label="Dismiss" className="-m-1 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <X className="size-4" aria-hidden="true" />
                </button>
            )}
        </div>
    )
}

/** Nothing to show yet: say why and what to do. */
export function EmptyState({ icon: Icon, title, children, action, className }: {
    icon?: ComponentType<{ className?: string }>; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string
}) {
    return (
        <div className={cn("flex flex-col items-center justify-center gap-2 px-6 py-10 text-center", className)}>
            {Icon && <span className="mb-1 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><Icon className="size-5" /></span>}
            <p className="text-sm font-medium text-foreground">{title}</p>
            {children && <p className="max-w-sm text-sm text-muted-foreground">{children}</p>}
            {action && <div className="mt-2">{action}</div>}
        </div>
    )
}

/** A grey block that holds the place of content while it loads. */
export function Skeleton({ className }: { className?: string }) {
    return <div aria-hidden="true" className={cn("animate-pulse rounded-md bg-muted", className)} />
}

/** Rows of skeletons in a section's shape, announced as loading. */
export function SkeletonRows({ rows = 3, className }: { rows?: number; className?: string }) {
    return (
        <div className={cn("space-y-2 p-4", className)} aria-busy="true" aria-label="Loading">
            {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-8" />)}
        </div>
    )
}
