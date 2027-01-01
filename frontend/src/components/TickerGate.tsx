import type { ReactNode } from "react"
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { resolveTicker } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/**
 * Pages keyed by `/:ticker` see the listing the user meant: `/research/ITC` becomes `/research/ITC.NS`
 * before the page loads, so it never analyses (or pays for a report on) an unrelated US symbol.
 * Only an exact ticker opens a page; `?name=1` (typed text from the command palette) may match a company name.
 */
export default function TickerGate({ children }: { children: ReactNode }) {
    const { ticker = "" } = useParams()
    const { pathname } = useLocation()
    const exact = !useSearchParams()[0].has("name")
    const { data: resolved, isPending } = useQuery({
        queryKey: ["resolveTicker", ticker.toUpperCase(), exact],
        queryFn: () => resolveTicker(ticker, exact),
        staleTime: Infinity,
        enabled: !!ticker,
    })

    if (ticker && isPending) {
        return <p role="status" className="p-6 text-sm text-muted-foreground">Finding the listing for {ticker.toUpperCase()}…</p>
    }
    if (resolved && (resolved !== ticker.toUpperCase() || !exact)) {
        return <Navigate replace to={pathname.replace(/[^/]+$/, encodeURIComponent(resolved))} />
    }
    if (ticker && resolved === null) return <NotListed ticker={ticker.toUpperCase()} />
    return <>{children}</>
}

/** A ticker no exchange lists (a typo, or a company before its IPO): no stock page, which would show made-up numbers. */
function NotListed({ ticker }: { ticker: string }) {
    const navigate = useNavigate()
    const leave = () => ((window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate("/research", { replace: true }))
    return (
        <Dialog open onOpenChange={open => !open && leave()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>No stock called {ticker}</DialogTitle>
                    <DialogDescription>No exchange lists this ticker. Check the spelling, or search by company name with the bar at the top. If the company is about to go public, it may be in Upcoming IPOs.</DialogDescription>
                </DialogHeader>
                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={leave}>Go back</Button>
                    <Button asChild><Link to="/ipos" replace>Explore Upcoming IPOs</Link></Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
