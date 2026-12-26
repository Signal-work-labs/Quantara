import type { ReactNode } from "react"
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { resolveTicker } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/**
 * Pages keyed by `/:ticker` see the listing the user meant: `/research/ITC` becomes `/research/ITC.NS`
 * before the page loads, so it never analyses (or pays for a report on) an unrelated US symbol.
 */
export default function TickerGate({ children }: { children: ReactNode }) {
    const { ticker = "" } = useParams()
    const { pathname } = useLocation()
    const { data: resolved, isPending } = useQuery({
        queryKey: ["resolveTicker", ticker.toUpperCase()],
        queryFn: () => resolveTicker(ticker),
        staleTime: Infinity,
        enabled: !!ticker,
    })

    if (ticker && isPending) {
        return <p role="status" className="p-6 text-sm text-muted-foreground">Finding the listing for {ticker.toUpperCase()}…</p>
    }
    if (resolved && resolved !== ticker.toUpperCase()) {
        return <Navigate replace to={pathname.replace(/[^/]+$/, encodeURIComponent(resolved))} />
    }
    if (ticker && resolved === null) return <NotListed />
    return <>{children}</>
}

/** A name no exchange lists (often a company before its IPO): no stock page, which would show made-up numbers. */
function NotListed() {
    const navigate = useNavigate()
    const leave = () => ((window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate("/research", { replace: true }))
    return (
        <Dialog open onOpenChange={open => !open && leave()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>Stock Not Listed Yet</DialogTitle>
                    <DialogDescription>This stock isn't listed on the market yet. Explore the Upcoming IPO section to discover companies preparing to go public.</DialogDescription>
                </DialogHeader>
                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={leave}>Go back</Button>
                    <Button asChild><Link to="/events?tab=ipos" replace>Explore Upcoming IPOs</Link></Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
