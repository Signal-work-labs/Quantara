import * as Popover from "@radix-ui/react-popover"
import { Info } from "lucide-react"
import { useState, type ReactNode } from "react"
import { GLOSSARY, type GlossaryKey } from "@/lib/glossary"

/** An (i) beside a label that explains it. Opens on hover, keyboard focus or tap, so it also works on phones,
 *  unlike Tip. `about` names the thing for screen readers: "About Risk score". */
export function InfoTip({ about, children }: { about: string; children: ReactNode }) {
    return (
        <Explain aria-label={`About ${about}`} explains={children}
            className="relative inline-flex size-5 shrink-0 items-center justify-center rounded-full [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3 [@media(pointer:coarse)]:after:content-[''] align-middle text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Info className="size-3.5" aria-hidden="true" />
        </Explain>
    )
}

/** A jargon word (ETF, P/E…) with a dotted underline that opens its plain-language meaning from the glossary. */
export function Term({ name, children }: { name: GlossaryKey; children?: ReactNode }) {
    const { term, meaning } = GLOSSARY[name]
    return (
        <Explain explains={<><strong className="font-semibold">{term}</strong> · {meaning}</>}
            className="cursor-help rounded-sm underline decoration-dotted decoration-muted-foreground/70 underline-offset-4 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {children ?? term}
        </Explain>
    )
}

function Explain({ explains, className, children, ...rest }: { explains: ReactNode; className: string; children: ReactNode; "aria-label"?: string }) {
    const [open, setOpen] = useState(false)
    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger {...rest} className={className}
                onPointerEnter={e => e.pointerType === "mouse" && setOpen(true)}
                onPointerLeave={e => e.pointerType === "mouse" && setOpen(false)}
                // hovering already opened it: a mouse click mustn't toggle it shut (keyboard and touch still toggle)
                onClick={e => { if ((e.nativeEvent as PointerEvent).pointerType === "mouse") { e.preventDefault(); setOpen(true) } }}>
                {children}
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content side="top" sideOffset={6} collisionPadding={12}
                    onOpenAutoFocus={e => e.preventDefault()}
                    className="z-50 max-w-xs rounded-md border border-border bg-popover px-3 py-2 text-xs font-normal leading-relaxed text-popover-foreground shadow-md">
                    {explains}
                    <Popover.Arrow className="fill-popover" />
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    )
}
