import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Bell, ListChecks, Newspaper, TrendingUp } from "lucide-react"
import Panel from "@/components/Panel"
import { useAuth } from "@/context/AuthContext"
import { useActionPlan, usePortfolioUpdates } from "@/hooks/usePortfolios"
import api from "@/lib/api"
import { cleanTickerDisplay } from "@/lib/currency"
import { loadDone, stepKey } from "@/lib/planTicks"
import { timeAgo } from "@/lib/utils"

const LAST_KEY = "quantara-last-visit"
const MAX_ITEMS = 6

interface FiredAlert { id: number; kind: "signal" | "price"; message: string | null; ticker: string; detected_at: string }

/** The previous visit to Home on this device, then today's visit stored for next time. */
function usePreviousVisit(): string | null {
    const [previous] = useState(() => { try { return localStorage.getItem(LAST_KEY) } catch { return null } })
    useEffect(() => { try { localStorage.setItem(LAST_KEY, new Date().toISOString()) } catch { /* private window */ } }, [])
    return previous
}

/** What's new on your holdings since you last opened Home: verdict changes, news and results, alerts that fired,
 *  and what's left of this month's plan. Nothing on a first visit, and hidden when nothing changed. */
export default function SinceLastVisit() {
    const since = usePreviousVisit()
    const { token } = useAuth()
    const { data: portfolios } = usePortfolioUpdates()
    const { data: plan } = useActionPlan()
    const { data: alerts } = useQuery({  // the bell's query: same key, so no second request
        queryKey: ["watchlistAlerts"],
        queryFn: async () => (await api.get<{ alerts: FiredAlert[]; unread_count: number }>("/watchlist/alerts")).data,
        enabled: !!token,
    })
    if (!since || !portfolios) return null

    const sinceDay = since.slice(0, 10)
    const names = new Map(portfolios.flatMap(p => p.performance.holdings.map(h => [h.ticker, h.name] as const)))
    const seen = new Set<string>()
    const news = portfolios.flatMap(p => Object.entries(p.updates).flatMap(([ticker, items]) =>
        items.filter(u => !u.upcoming && u.day > sinceDay).map(u => ({ ticker, ...u }))))
        .filter(u => { const k = `${u.ticker}|${u.text}`; return seen.has(k) ? false : (seen.add(k), true) })  // one stock, two portfolios
        .sort((a, b) => (a.kind === "verdict" ? -1 : 0) - (b.kind === "verdict" ? -1 : 0) || b.day.localeCompare(a.day))
    const fired = (alerts?.alerts ?? []).filter(a => a.detected_at > since)
    const done = new Set(loadDone())
    const pending = (plan?.steps ?? []).filter(s => !done.has(stepKey(s))).length
    if (!news.length && !fired.length && !pending) return null

    const name = (ticker: string) => names.get(ticker) ?? cleanTickerDisplay(ticker)
    return (
        <Panel id="since-last-visit" info="Verdict changes, news, results and alerts that fired on your holdings since your previous visit." title="Since you last looked" description={`Your last visit was ${timeAgo(since)}`}>
            <ul className="divide-y divide-border px-4 pb-2 text-sm">
                {news.slice(0, MAX_ITEMS).map(u => (
                    <li key={`${u.ticker}${u.text}`} className="flex items-start gap-3 py-2.5">
                        {u.kind === "verdict"
                            ? <TrendingUp className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                            : <Newspaper className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        <span className="min-w-0 flex-1">
                            <Link to={`/research/${u.ticker}`} className="font-medium text-foreground hover:text-primary">{name(u.ticker)}</Link>
                            <span className="text-muted-foreground"> · {u.text}</span>
                        </span>
                    </li>
                ))}
                {news.length > MAX_ITEMS && (
                    <li className="py-2.5 text-xs text-muted-foreground">
                        And {news.length - MAX_ITEMS} more under <a href="#portfolio-updates" className="text-primary hover:underline">Your holdings</a>.
                    </li>
                )}
                {fired.length > 0 && (
                    <li className="flex items-start gap-3 py-2.5">
                        <Bell className="mt-0.5 size-4 shrink-0 text-q-warning" aria-hidden="true" />
                        <span className="text-foreground">{fired.length} alert{fired.length === 1 ? "" : "s"} fired
                            <span className="text-muted-foreground">: {fired.slice(0, 3).map(a => a.message ?? cleanTickerDisplay(a.ticker)).join("; ")}{fired.length > 3 ? "…" : ""}</span>
                        </span>
                    </li>
                )}
                {pending > 0 && (
                    <li className="flex items-start gap-3 py-2.5">
                        <ListChecks className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                        <Link to="/plan" className="text-foreground hover:text-primary">
                            {pending} step{pending === 1 ? "" : "s"} left in this month's plan
                        </Link>
                    </li>
                )}
            </ul>
        </Panel>
    )
}
