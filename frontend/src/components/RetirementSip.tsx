import { Link } from "react-router-dom"
import AdviceNotice from "@/components/AdviceNotice"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { useSavingsGoals, useSipPlan, type SipHolding } from "@/hooks/usePortfolios"
import { savingsGoalProgress } from "@/lib/calculators"
import { WHERE, fundName } from "@/lib/format"
import { money } from "@/lib/money"

const label = (h: SipHolding) => h.kind === "fund" ? fundName(h.name) : h.name
const record = (h: SipHolding) => h.return_pct == null || h.peer_median == null ? null
    : `${h.years === 1 ? "1 year" : `${h.years} years`}: ${h.return_pct.toFixed(1)}% a year vs ${h.peer_median.toFixed(1)}% for ${h.peers}`

/** Under the Retirement calculator: where its monthly SIP goes, by your target mix, into what you hold that keeps
 *  up with its peers, and which funds to consider where nothing does. */
export default function RetirementSip({ monthly, years }: { monthly: number; years: number }) {
    const { data, isLoading, isError } = useSipPlan(monthly, years)
    const classes = Array.isArray(data?.classes) ? data.classes : []
    const goals = useSavingsGoals().data?.goals ?? []
    const today = new Date().toISOString().slice(0, 10)
    // what the other goals take each month: their plan if on track, else what closes the gap (a passed date can't be helped monthly)
    const forGoals = goals.reduce((t, g) => {
        const p = savingsGoalProgress(g, today)
        return t + (p.onTrack ? g.monthly_now : Number.isFinite(p.needed) ? p.needed : 0)
    }, 0)
    return (
        <Panel id="retirement-sip" info="Money moves from equity towards debt over the last 10 years before you retire, arriving at 30% equity on the day." title="Where to put the SIP"
            description={data?.basis ? `${money(monthly, "INR")} a month, aimed at ${data.basis}.` : undefined}>
            {isLoading ? <PanelSkeleton rows={3} />
                : isError || !classes.length ? <PanelMessage alert>Couldn't work out where the SIP should go.</PanelMessage>
                : (
                    <div className="p-4 space-y-4">
                        <ul className="space-y-4">
                            {classes.map(c => {
                                const picks = c.picks ?? [], skipped = c.skipped ?? [], suggestions = c.suggestions ?? []
                                return (
                                    <li key={c.asset_class} className="text-sm space-y-1">
                                        <p className="flex justify-between gap-2">
                                            <span className="capitalize text-foreground font-medium">{c.asset_class} <span className="text-muted-foreground font-normal">· target {c.target_pct}%</span></span>
                                            <span className="tabular-nums">{money(c.amount, "INR")}</span>
                                        </p>
                                        {c.amount < 1 && <p className="text-xs text-muted-foreground">Nothing this month: you already hold enough {c.asset_class}.</p>}
                                        {c.amount >= 1 && picks.map(p => (
                                            <p key={p.code} className="text-xs flex justify-between gap-2">
                                                <span>{label(p)}{p.chosen && <span className="text-muted-foreground"> · your choice</span>}{record(p) && <span className="text-muted-foreground"> · {record(p)}</span>}
                                                    {p.overlap && <span className="block text-q-warning">{p.overlap}: one of the two is enough</span>}</span>
                                                <span className="tabular-nums shrink-0">{money(p.amount, "INR")}</span>
                                            </p>
                                        ))}
                                        {skipped.length > 0 && (
                                            <p className="text-xs text-muted-foreground">
                                                Nothing new for what lags its peers: {skipped.map(s => `${label(s)} (${record(s)})`).join("; ")}.
                                            </p>
                                        )}
                                        {suggestions.length > 0 ? (
                                            <div className="text-xs text-muted-foreground">
                                                <p>None of your {c.asset_class} funds keeps up with its peers. Funds worth a look:</p>
                                                <ul className="mt-0.5 list-disc pl-4">
                                                    {suggestions.map(s => <li key={s.code}>{label(s)}{record(s) && ` · ${record(s)}`}</li>)}
                                                </ul>
                                            </div>
                                        ) : c.amount >= 1 && !picks.length && (
                                            <p className="text-xs text-muted-foreground">
                                                None of your holdings is in {c.asset_class} yet: {WHERE[c.asset_class as keyof typeof WHERE] ?? "a fund in this class"}.
                                            </p>
                                        )}
                                    </li>
                                )
                            })}
                        </ul>
                        {forGoals >= 1 && (
                            <p className="text-sm border-t border-border pt-3" data-testid="sip-goals">
                                Your {goals.length === 1 ? "other goal needs" : `${goals.length} other goals need`} about {money(Math.round(forGoals), "INR")} a month on top of this.{" "}
                                <Link to="/calculators?tab=goals" className="underline hover:text-foreground">See goals</Link>
                            </p>
                        )}
                        <p className="text-xs text-muted-foreground border-t border-border pt-3">
                            Classes below your target get this month's money first, so the split changes as your holdings grow.
                            Funds are compared with others in their category (index funds with the same index), on 3-year returns
                            where they have them; stocks with their sector over a year. Past returns don't predict future ones.
                            Change the target in any portfolio's <Link to="/portfolios" className="underline hover:text-foreground">balance check</Link>.
                        </p>
                        <AdviceNotice />
                    </div>
                )}
        </Panel>
    )
}
