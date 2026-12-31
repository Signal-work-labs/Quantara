import { cn } from "@/lib/utils"

// Hues that stay readable as a tinted circle in light and dark themes; each company keeps the same one everywhere.
const HUES = [175, 211, 30, 265, 340, 145, 195, 12, 48, 290]
const FILLER = new Set(["limited", "ltd", "ltd.", "the", "and", "&", "of", "india", "industries", "fund", "plan", "direct", "growth"])

function initials(name: string | null | undefined, ticker: string) {
    const words = (name ?? "").split(/[\s-]+/).filter(w => /^[a-z0-9]/i.test(w) && !FILLER.has(w.toLowerCase()))
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase()
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
    return ticker.replace(/^\^/, "").slice(0, 2).toUpperCase()
}

function hue(key: string) {
    let h = 0
    for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0
    return HUES[h % HUES.length]
}

/** A coloured circle with the company's initials, so lists of stocks are easy to scan. Decorative: the name sits beside it. */
export default function StockBadge({ ticker, name, size = "md", className }: { ticker: string; name?: string | null; size?: "sm" | "md" | "lg"; className?: string }) {
    return (
        <span aria-hidden="true" style={{ "--badge-h": hue(ticker) } as React.CSSProperties}
            className={cn("stock-badge inline-flex shrink-0 select-none items-center justify-center rounded-full font-display font-semibold",
                size === "sm" ? "size-7 text-[10px]" : size === "lg" ? "size-11 text-sm" : "size-8 text-[11px]", className)}>
            {initials(name, ticker)}
        </span>
    )
}
