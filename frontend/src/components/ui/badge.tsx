import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/** Small labels. Tones carry meaning everywhere: positive (Buy, gains, covered), negative (Avoid, losses, gaps),
 *  warning (Hold, needs a look), info (new, live), neutral (categories, exchanges). */
const badgeVariants = cva(
    "inline-flex items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium",
    {
        variants: {
            variant: {
                neutral: "border-border bg-muted/60 text-muted-foreground",
                positive: "border-q-risk-low/30 bg-q-risk-low/10 text-q-risk-low",
                negative: "border-q-risk-high/30 bg-q-risk-high/10 text-q-risk-high",
                warning: "border-q-warning/30 bg-q-warning/10 text-q-warning",
                info: "border-primary/30 bg-primary/10 text-primary",
                // older names, kept so existing uses read the same
                default: "border-transparent bg-primary text-primary-foreground",
                secondary: "border-transparent bg-secondary text-secondary-foreground",
                destructive: "border-transparent bg-destructive text-destructive-foreground",
                outline: "border-border text-foreground",
            },
            dot: { true: "before:size-1.5 before:rounded-full before:bg-current before:content-['']", false: "" },
        },
        defaultVariants: { variant: "neutral", dot: false },
    }
)

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, dot, ...props }: BadgeProps) {
    return <span className={cn(badgeVariants({ variant, dot }), className)} {...props} />
}

// eslint-disable-next-line react-refresh/only-export-components
export { Badge, badgeVariants }
