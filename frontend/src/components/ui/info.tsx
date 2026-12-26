import * as Popover from "@radix-ui/react-popover"
import { Info } from "lucide-react"
import { useState, type ReactNode } from "react"

/** An (i) beside a label that explains it. Opens on hover, keyboard focus or tap, so it also works on phones,
 *  unlike Tip. `about` names the thing for screen readers: "About Risk score". */
export function InfoTip({ about, children }: { about: string; children: ReactNode }) {
    const [open, setOpen] = useState(false)
    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger
                aria-label={`About ${about}`}
                onPointerEnter={e => e.pointerType === "mouse" && setOpen(true)}
                onPointerLeave={e => e.pointerType === "mouse" && setOpen(false)}
                className="relative inline-flex size-5 shrink-0 items-center justify-center rounded-full [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3 [@media(pointer:coarse)]:after:content-[''] align-middle text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Info className="size-3.5" aria-hidden="true" />
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content side="top" sideOffset={6} collisionPadding={12}
                    onOpenAutoFocus={e => e.preventDefault()}
                    className="z-50 max-w-xs rounded-md border border-border bg-popover px-3 py-2 text-xs font-normal leading-relaxed text-popover-foreground shadow-md">
                    {children}
                    <Popover.Arrow className="fill-popover" />
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    )
}
