import { Link } from "react-router-dom"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { useSignals } from "@/hooks/useSignals"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cleanTickerDisplay } from "@/lib/currency"

const DIRECTION = {
    BULLISH: { word: "Positive", tone: "positive" },
    BEARISH: { word: "Negative", tone: "negative" },
    NEUTRAL: { word: "Neutral", tone: "neutral" },
    VOLATILITY: { word: "Volatile", tone: "warning" },
} as const

const SHOWN = 8

/** The newest market signals (deals, pledges, promoter stake changes), in words. */
export default function SignalsPanel() {
    const { data: signals = [], isLoading, isError, refetch } = useSignals()
    return (
        <Panel id="recent-signals" title="Recent signals" info="Bulk and block deals, promoter pledges and stake changes, from exchange disclosures. A signal says something happened, not whether to buy or sell." description="Bulk and block deals, promoter pledges and stake changes, newest first"
            action={<Button asChild variant="link" size="xs"><Link to="/signals">All signals</Link></Button>}>
            {isLoading ? <PanelSkeleton rows={4} /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load signals.</PanelMessage> : signals.length === 0 ? (
                <PanelMessage>No signals in the last few days.</PanelMessage>
            ) : (
                <ul className="divide-y divide-border">
                    {signals.slice(0, SHOWN).map((s, i) => (
                        <li key={i} className="px-4 py-2.5 text-sm">
                            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                <span>{s.time}</span>
                                <Badge variant={DIRECTION[s.type].tone} dot>{DIRECTION[s.type].word}</Badge>
                            </div>
                            <p className="mt-0.5 text-foreground">
                                {s.ticker && <Link to={`/research/${s.ticker}`} className="font-medium hover:text-primary">{cleanTickerDisplay(s.ticker)}</Link>}
                                {s.ticker ? " · " : ""}{s.summary ?? s.text}
                            </p>
                        </li>
                    ))}
                </ul>
            )}
        </Panel>
    )
}
