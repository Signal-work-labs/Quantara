import * as RTabs from "@radix-ui/react-tabs"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface TabItem<V extends string = string> { value: V; label: ReactNode; count?: number }

/** Section tabs with arrow-key navigation. Controlled, so the page can keep the tab in the URL.
 *  Put each panel in <TabPanel value=…>. */
export function Tabs<V extends string>({ value, onValueChange, items, label, children, className }: {
    value: V; onValueChange: (v: V) => void; items: readonly TabItem<V>[]; label: string; children: ReactNode; className?: string
}) {
    return (
        <RTabs.Root value={value} onValueChange={v => onValueChange(v as V)} className={cn("space-y-6", className)}>
            <RTabs.List aria-label={label} className="fade-x flex gap-1 overflow-x-auto border-b border-border [scrollbar-width:none]">
                {items.map(t => (
                    <RTabs.Trigger key={t.value} value={t.value}
                        // only the strip scrolls, so a tab set lower on a page never pulls the page down to it
                        ref={el => { const list = el?.parentElement; if (el && list && t.value === value && list.scrollWidth > list.clientWidth) list.scrollLeft = Math.max(0, el.offsetLeft - list.offsetLeft - 16) }}
                        className="-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:border-primary data-[state=active]:bg-accent/50 data-[state=active]:text-primary rounded-t-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:rounded-sm">
                        {t.label}
                        {t.count != null && <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{t.count}</span>}
                    </RTabs.Trigger>
                ))}
            </RTabs.List>
            {children}
        </RTabs.Root>
    )
}

export function TabPanel({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
    return <RTabs.Content value={value} className={cn("focus-visible:outline-none", className)}>{children}</RTabs.Content>
}

/** A small one-of-several switch, like 1M / 6M / 1Y on a chart or Table / Cards views: a labelled group of
 *  toggle buttons, the chosen one pressed. */
export function Segmented<V extends string>({ value, onValueChange, items, label, size = "sm", className }: {
    value: V; onValueChange: (v: V) => void; items: readonly TabItem<V>[]; label: string; size?: "xs" | "sm"; className?: string
}) {
    return (
        <div role="group" aria-label={label} className={cn("inline-flex rounded-md border border-border bg-muted/40 p-0.5", className)}>
            {items.map(t => (
                <button key={t.value} type="button" aria-pressed={t.value === value} onClick={() => onValueChange(t.value)}
                    className={cn("inline-flex items-center gap-1.5 rounded px-2.5 font-medium text-muted-foreground transition-colors hover:text-foreground",
                        "aria-pressed:bg-card aria-pressed:text-primary aria-pressed:font-semibold aria-pressed:shadow-sm aria-pressed:ring-1 aria-pressed:ring-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        size === "xs" ? "h-6 text-xs" : "h-7 text-sm")}>
                    {t.label}
                </button>
            ))}
        </div>
    )
}

/** Filter chips: pick one category (or "All") from a wrapping row. Each chip is a pressed/unpressed button. */
export function Chips<V extends string>({ value, onValueChange, items, label, allLabel = "All", className }: {
    value: V | null; onValueChange: (v: V | null) => void; items: readonly TabItem<V>[]; label: string; allLabel?: ReactNode | null; className?: string
}) {
    const chip = (on: boolean) => cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground")
    return (
        <div role="group" aria-label={label} className={cn("flex flex-wrap gap-1.5", className)}>
            {allLabel !== null && <button type="button" aria-pressed={value === null} onClick={() => onValueChange(null)} className={chip(value === null)}>{allLabel}</button>}
            {items.map(t => (
                <button key={t.value} type="button" aria-pressed={value === t.value} onClick={() => onValueChange(allLabel === null && value === t.value ? null : t.value)} className={chip(value === t.value)}>
                    {t.label}{t.count != null && <span className="tabular-nums opacity-70">{t.count}</span>}
                </button>
            ))}
        </div>
    )
}
