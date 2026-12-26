import { cn } from "@/lib/utils"

/** Kosh, the research assistant: a speech bubble holding a stack of coins ("ask" + "kosh", a treasury).
 *  Drawn on Lucide's 24px grid with its 2px round stroke, so it sits beside the other icons. */
export function KoshIcon({ className }: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
            className={cn("size-4 shrink-0", className)} aria-hidden="true">
            <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
            <ellipse cx="12" cy="10" rx="4" ry="1.6" />
            <path d="M8 10v3.5c0 .9 1.8 1.6 4 1.6s4-.7 4-1.6V10" />
        </svg>
    )
}
