import { Link } from "react-router-dom"
import AdviceNotice from "@/components/AdviceNotice"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { useRecommendations } from "@/hooks/useRecommendations"
import { riskWord } from "@/components/dashboard/riskWord"
import YourSectorTag from "@/components/YourSectorTag"
import { usePreferredSectors } from "@/hooks/useUserProfile"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { Tip } from "@/components/ui/tooltip"
import { useSort } from "@/hooks/useSort"
import { investor } from "@/lib/verdict"

type Key = "score" | "risk" | "research" | "signal"
const COLUMNS: [string, string, Key][] = [
    ["Match", "Overall fit for your profile, out of 100", "score"],
    ["Risk", "How risky the stock is, out of 100 (higher is riskier)", "risk"],
    ["Research", "Quality of the business from AI research, out of 100", "research"],
    ["Signals", "Recent market signals: deals, pledges, stake changes", "signal"],
]
const SIGNAL = { up: 1, neutral: 0, down: -1 } as Record<string, number>

/** Stocks that score best for the user's risk profile. */
export default function IdeasPanel({ riskLevel }: { riskLevel: string }) {
    const { data: ideas = [], isLoading, isError, refetch } = useRecommendations()
    const { rows, header } = useSort(ideas, (o, k: Key) => (k === "signal" ? SIGNAL[o.signal] ?? 0 : o[k]))
    const preferred = usePreferredSectors()
    // A tag on every row tells you nothing: show it only when it picks some out
    const tagSectors = ideas.some(o => !o.sector || !preferred.has(o.sector))
    return (
        <Panel id="ideas" title={`Ideas for ${investor(riskLevel)}`} info="Under each, what it means given what you already own. Match is a weighted score of research quality, recent signals, how the stock's risk fits your profile, and sector fit. Open a row's rank to see each part and its weight."
            description="A starting point, not a buy list: ranked on research, signals and fit with your risk.">
            <AdviceNotice className="px-4 pt-2" />
            {isLoading ? <PanelSkeleton /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load ideas.</PanelMessage> : ideas.length === 0 ? (
                <PanelMessage>No ideas yet. They appear once enough stocks have research reports.</PanelMessage>
            ) : (
                <Table label="Ideas">
                    <THead><tr>
                        <Th>Stock</Th>
                        {COLUMNS.map(([name, help, key]) => (
                            <Th key={name} numeric {...header(key)}>
                                <Tip label={help}><span className="underline decoration-dotted underline-offset-4">{name}</span></Tip>
                            </Th>
                        ))}
                    </tr></THead>
                    <TBody>
                        {rows.map(o => (
                            <Tr key={o.ticker}>
                                <Td>
                                    <Link to={`/research/${o.ticker}`} className="font-medium text-foreground hover:text-primary">{o.ticker}</Link>
                                    {tagSectors && <YourSectorTag sector={o.sector} />}
                                    {o.you && (
                                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                                            <Tip label={o.you.note}>
                                                <span className="underline decoration-dotted underline-offset-4">
                                                    {o.you.held ? "You own it · " : ""}{o.you.action}
                                                </span>
                                            </Tip>
                                        </div>
                                    )}
                                </Td>
                                <Td numeric className="font-semibold">
                                    <details>
                                        <summary aria-label={`Why ${o.ticker} ranks #${o.rank}`} className="cursor-pointer underline decoration-dotted underline-offset-4">
                                            {o.score.toFixed(1)}
                                        </summary>
                                        <div className="mt-2 min-w-28 text-left text-xs font-normal text-muted-foreground">
                                            <p className="font-medium text-foreground">Rank #{o.rank} · match factors</p>
                                            <ul className="mt-1 space-y-1">
                                                {([
                                                    ["Research", o.factors.research_score, o.weights?.research],
                                                    ["Signals", o.factors.signal_score, o.weights?.signal],
                                                    ["Risk fit", o.factors.risk_alignment_score, o.weights?.risk_alignment],
                                                    ["Sector fit", o.factors.macro_fit_score, o.weights?.macro_fit],
                                                ] as const).map(([label, value, weight]) => (
                                                    <li key={label}>{label} {value.toFixed(1)}/100{weight != null ? ` · ${Math.round(weight * 100)}% weight` : ""}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    </details>
                                </Td>
                                <Td numeric className="text-xs">{riskWord(o.risk)} <span className="text-muted-foreground">· {Number.isFinite(o.risk) ? o.risk.toFixed(1) : "—"}</span></Td>
                                <Td numeric>{o.research}</Td>
                                <Td numeric className="text-xs">{o.signal === "up" ? "Strong" : o.signal === "down" ? "Weak" : "Neutral"}</Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            )}
        </Panel>
    )
}
