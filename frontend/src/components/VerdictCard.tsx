import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import apiClient from "@/lib/api"
import { cn } from "@/lib/utils"
import { dataCallLabel, investor } from "@/lib/verdict"
import { fullDay } from "@/lib/format"
import Scorecard, { type ScoreArea } from "@/components/stock/Scorecard"

interface Verdict {
    verdict: "Buy" | "Hold" | "Avoid" | "Unrated"
    final_score: number | null
    reasons: string[]
    missing: string[]
    user_risk_level: string
    basis?: "ai" | "data"
    pros?: string[]
    cons?: string[]
    sourced?: boolean
    inputs?: {
        label: string
        value: number | null
        points: number | null
        state: "used" | "missing" | "stale"
        source: string | null
        source_url: string | null
        as_of: string | null
        basis: string | null
    }[]
    adjustments?: { reason: string; points: number }[]
    you?: ForYou | null
    scorecard?: ScoreArea[]
}

/** The verdict against what the viewer already owns, all portfolios together, counting what their funds hold. */
interface ForYou {
    action: string
    note: string
    held: boolean
    stock_pct: number | null
    sector: string | null
    sector_pct: number | null
    max_stock: number
    max_sector: number
}

function Share({ label, pct, limit }: { label: string; pct: number; limit: number }) {
    const over = pct > limit
    return (
        <li className="flex justify-between gap-3">
            <span>{label}</span>
            <span className={cn("tabular-nums", over && "font-medium text-q-risk-high")}>
                {pct}% of your portfolio · limit {limit}%{over ? " · over" : ""}
            </span>
        </li>
    )
}

function ForYouNote({ you }: { you: ForYou }) {
    return (
        <div className="mt-3 rounded-lg border border-border/60 bg-muted/30 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <h3 className="text-sm font-semibold text-foreground">For you: {you.action}</h3>
                <span className="text-[11px] text-muted-foreground">{you.held ? "You own it" : "Not in your portfolios"}</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{you.note}</p>
            {(you.held && you.stock_pct != null) || you.sector_pct != null ? (
                <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                    {you.held && you.stock_pct != null && <Share label="This stock" pct={you.stock_pct} limit={you.max_stock} />}
                    {you.sector && you.sector_pct != null && <Share label={you.sector} pct={you.sector_pct} limit={you.max_sector} />}
                </ul>
            ) : null}
            <p className="mt-2 text-[11px] text-muted-foreground">
                Counts all your portfolios and the stocks inside your funds. Change the limits in any{" "}
                <Link to="/portfolios" className="underline underline-offset-2 hover:text-foreground">portfolio's Balance check</Link>.
            </p>
        </div>
    )
}

const TONE: Record<Verdict["verdict"], string> = {
    Buy: "text-q-risk-low border-q-risk-low/40 bg-q-risk-low/10",
    Hold: "text-q-warning border-q-warning/40 bg-q-warning/10",
    Avoid: "text-q-risk-high border-q-risk-high/40 bg-q-risk-high/10",
    Unrated: "text-muted-foreground border-border bg-muted/30",
}
// Not red: it isn't a warning that the price will fall
const WEAK_TONE = "text-muted-foreground border-border bg-muted/40"

const useVerdict = (ticker: string, version?: string | number | null) => useQuery({
    queryKey: ["verdict", ticker, version],
    queryFn: async () => (await apiClient.get<Verdict>(`/recommendations/${ticker}/verdict`)).data,
})

/** The call alone, for the top of the stock page: same request as the card, so no second fetch. */
export function VerdictBadge({ ticker, version }: { ticker: string; version?: string | number | null }) {
    const { data } = useVerdict(ticker, version)
    if (!data) return null
    const verdict = data.verdict && data.verdict in TONE ? data.verdict : "Unrated"
    const fromData = data.basis === "data"
    return (
        <a href="#s-verdict" className={cn("inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm font-semibold hover:underline",
            fromData && verdict === "Avoid" ? WEAK_TONE : TONE[verdict])}>
            {fromData ? dataCallLabel(verdict) : verdict}
            {data.final_score != null && <span className="text-xs font-normal opacity-80">· {data.final_score}/100</span>}
        </a>
    )
}

/** Buy / Hold / Avoid for the viewer's risk profile, with pros and cons; `version` refetches once research or risk lands. */
export default function VerdictCard({ ticker, version }: { ticker: string; version?: string | number | null }) {
    const { data, isLoading } = useVerdict(ticker, version)
    // Unknown values (an older or failing API) fall back to Unrated instead of crashing the page
    const verdict = data?.verdict && data.verdict in TONE ? data.verdict : "Unrated"
    const fromData = data?.basis === "data"
    const weakNumbers = fromData && verdict === "Avoid"

    return (
        <section aria-label="Verdict" className="rounded-xl border border-border/60 bg-card p-4">
            <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-foreground">
                    Verdict{data?.user_risk_level ? ` for ${investor(data.user_risk_level)}` : ""}
                </h2>
                {data?.final_score != null && (
                    <span className="text-xs text-muted-foreground" title="Overall score behind the verdict">Score <span className="tabular-nums">{data.final_score}/100</span></span>
                )}
            </div>
            <div className={cn("mt-2 inline-block rounded-md border px-3 py-1 text-lg font-semibold", weakNumbers ? WEAK_TONE : TONE[verdict])}>
                {isLoading ? "…" : fromData ? dataCallLabel(verdict) : verdict}
            </div>
            {data && verdict !== "Unrated" && (
                <p className="mt-1 text-xs text-muted-foreground">
                    {data.sourced ? "From dated stock inputs, with your risk profile applied separately."
                        : fromData ? "From the stock's numbers. The AI verdict replaces this once research is generated."
                        : "From AI research, risk and signals."}
                </p>
            )}
            {weakNumbers && !data?.sourced && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                    Its returns, profits or debt look weak. In a 2023–25 backtest, stocks like this did no worse than
                    the typical stock, so this describes the numbers and is not a call to sell.
                </p>
            )}
            {data?.you && verdict !== "Unrated" && <ForYouNote you={data.you} />}
            {data && verdict === "Unrated" && (
                <p className="mt-2 text-xs text-muted-foreground">Not enough data on this stock yet to make a call.</p>
            )}
            {data?.reasons?.length ? (
                <ul className="mt-3 space-y-0.5 text-sm text-muted-foreground list-disc pl-4">
                    {data.reasons.map(r => <li key={r}>{r}</li>)}
                </ul>
            ) : null}
            {data && verdict !== "Unrated" && <ScoreKey />}
            {Array.isArray(data?.scorecard) && data.scorecard.some(a => a.grade !== "No data") && <Scorecard areas={data.scorecard} />}
            {(data?.pros?.length || data?.cons?.length) ? (
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                    <div>
                        <h3 className="font-medium text-foreground">Pros</h3>
                        {data.pros?.length ? (
                            <ul className="mt-1 space-y-0.5 list-disc pl-4 text-muted-foreground">{data.pros.map(p => <li key={p}>{p}</li>)}</ul>
                        ) : <p className="mt-1 text-muted-foreground">None stand out.</p>}
                    </div>
                    <div>
                        <h3 className="font-medium text-foreground">Cons</h3>
                        {data.cons?.length ? (
                            <ul className="mt-1 space-y-0.5 list-disc pl-4 text-muted-foreground">{data.cons.map(c => <li key={c}>{c}</li>)}</ul>
                        ) : <p className="mt-1 text-muted-foreground">None stand out.</p>}
                    </div>
                </div>
            ) : null}
            {fromData && !!data?.inputs?.length && (
                <details className="mt-4 border-t border-border/60 pt-3">
                    <summary className="cursor-pointer text-sm font-medium text-foreground">
                        {verdict === "Unrated" ? "What’s missing from this score?" : "Why this score?"}
                    </summary>
                    <p className="mt-2 text-xs text-muted-foreground">
                        The score starts at 50 and needs at least four usable metrics. Stale or missing inputs add no points.
                        {!data.sourced && " Older stored values don’t have verified per-metric dates."}
                    </p>
                    <ul className="mt-2 divide-y divide-border/60">
                        {data.inputs.map(input => (
                            <li key={input.label} className="flex justify-between gap-4 py-2 text-sm">
                                <div className="min-w-0">
                                    <div>{input.label}</div>
                                    {(input.source || input.as_of) && (
                                        <div className="break-words text-xs text-muted-foreground">
                                            {input.source_url ? (
                                                <a href={input.source_url} target="_blank" rel="noreferrer" className="underline underline-offset-2">{input.source}</a>
                                            ) : input.source}
                                            {input.as_of && <> · <time dateTime={input.as_of}>{fullDay(input.as_of)}</time></>}
                                            {input.basis && <> · {input.basis}</>}
                                        </div>
                                    )}
                                </div>
                                <div className="shrink-0 text-right tabular-nums text-muted-foreground">
                                    {input.value != null && (
                                        <div>{input.value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                                            {input.label === "Promoter stake change" ? " pp" : ["Debt / equity", "Price / earnings"].includes(input.label) ? "×" : "%"}
                                        </div>
                                    )}
                                    <div className="text-xs">
                                        {input.state === "stale" ? "Stale · excluded" : input.state === "missing" ? "Missing"
                                            : input.points != null ? `${input.points > 0 ? "+" : ""}${input.points} pts` : ""}
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ul>
                    {data.adjustments?.map(adjustment => (
                        <p key={adjustment.reason} className="mt-2 text-xs text-muted-foreground">
                            {adjustment.reason}{adjustment.points !== 0 ? ` · ${adjustment.points > 0 ? "+" : ""}${adjustment.points} pts` : ""}
                        </p>
                    ))}
                </details>
            )}
        </section>
    )
}

/** The page shows several scores out of 100; this says which is which, so they don't read as rival answers. */
function ScoreKey() {
    return (
        <details className="mt-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">What do the scores mean?</summary>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="font-medium text-foreground">Score</dt><dd>The overall mark behind this verdict. Higher is better.</dd>
                <dt className="font-medium text-foreground">Research outlook</dt><dd>What the AI report thinks of the business, pulled toward 50 when its data is incomplete. Higher is better.</dd>
                <dt className="font-medium text-foreground">Fit with your risk profile</dt><dd>How close the stock's risk is to the risk you chose in your profile. Higher is a closer fit.</dd>
                <dt className="font-medium text-foreground">Market signals</dt><dd>Recent deals, stake changes and news. 50 is neutral.</dd>
                <dt className="font-medium text-foreground">Risk (in Key numbers)</dt><dd>How much the stock swings and how much it borrows. Higher means riskier, which is not the same as worse.</dd>
            </dl>
        </details>
    )
}
