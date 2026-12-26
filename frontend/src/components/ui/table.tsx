import * as React from "react"
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react"
import { cn } from "@/lib/utils"

/** Data tables. Numbers right-aligned in tabular figures; a sticky first column keeps the name in view when a wide
 *  table scrolls sideways; sortable headers announce their order. Wrap the <table> in <Table> for the scroll box. */
export function Table({ className, children, label, bleed, ...props }: React.TableHTMLAttributes<HTMLTableElement> & {
    label?: string
    /** Reach the card's edges (the card has 1rem padding). Set on the scroll box, so a pinned first column stays aligned. */
    bleed?: boolean
}) {
    return (
        <div className={cn("max-md:fade-x relative overflow-x-auto", bleed ? "-mx-4 w-[calc(100%+2rem)]" : "w-full")} role={label ? "region" : undefined} aria-label={label} tabIndex={label ? 0 : undefined}>
            <table className={cn("w-full border-collapse text-sm", className)} {...props}>{children}</table>
        </div>
    )
}

export function THead({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
    return <thead className={cn("border-b border-border text-xs font-bold text-foreground", className)} {...props} />
}

export function TBody({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
    return <tbody className={cn("divide-y divide-border/70", className)} {...props} />
}

export function Tr({ className, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
    return <tr className={cn("transition-colors hover:bg-muted/40", className)} {...props} />
}

type Align = "left" | "right" | "center"
const ALIGN: Record<Align, string> = { left: "text-left", right: "text-right", center: "text-center" }
const STICKY = "sticky left-0 z-[1] bg-card"
// On phones the first column (the name) stays put while the figures scroll sideways, and is wide enough to read
const PHONE_FIRST = "max-md:first:sticky max-md:first:left-0 max-md:first:z-[1] max-md:first:min-w-[8.5rem] max-md:first:bg-card"

export type SortDir = "asc" | "desc" | null

export function Th({ className, align = "left", numeric, sticky, sort, onSort, children, ...props }: React.ThHTMLAttributes<HTMLTableCellElement> & {
    align?: Align; numeric?: boolean; sticky?: boolean
    /** This column's current sort, when the table is sorted by it. Pass onSort to make the header clickable. */
    sort?: SortDir; onSort?: () => void
}) {
    const a = numeric ? "right" : align
    const Icon = sort === "asc" ? ArrowUp : sort === "desc" ? ArrowDown : ChevronsUpDown
    return (
        <th scope="col" aria-sort={sort === "asc" ? "ascending" : sort === "desc" ? "descending" : onSort ? "none" : undefined}
            className={cn("whitespace-nowrap px-3 py-2 font-bold first:pl-4 last:pr-4", PHONE_FIRST, ALIGN[a], sticky && STICKY, className)} {...props}>
            {onSort ? (
                <button type="button" onClick={onSort} className={cn("inline-flex items-center gap-1 rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", a === "right" && "flex-row-reverse", sort && "text-foreground")}>
                    {children}<Icon className={cn("size-3.5", !sort && "opacity-40")} aria-hidden="true" />
                </button>
            ) : children}
        </th>
    )
}

/** A cell. `rowHeader` makes it the row's header (<th scope="row">), so screen readers announce it with each value. */
export function Td({ className, align = "left", numeric, sticky, rowHeader, ...props }: React.TdHTMLAttributes<HTMLTableCellElement> & { align?: Align; numeric?: boolean; sticky?: boolean; rowHeader?: boolean }) {
    const cls = cn("px-3 py-2.5 align-middle first:pl-4 last:pr-4", PHONE_FIRST, ALIGN[numeric ? "right" : align], numeric && "whitespace-nowrap text-[13px] tabular-nums", sticky && STICKY, rowHeader && "font-normal", className)
    return rowHeader ? <th scope="row" className={cls} {...props} /> : <td className={cls} {...props} />
}
