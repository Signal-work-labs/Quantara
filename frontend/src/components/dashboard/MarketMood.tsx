import Panel from "@/components/Panel"
import type { Mood } from "@/hooks/useMarketOverview"
import { cn } from "@/lib/utils"

const ZONE_TONE: Record<Mood["zone"], string> = {
    "Extreme fear": "text-q-risk-high",
    Fear: "text-q-risk-high",
    Neutral: "text-foreground",
    Greed: "text-q-risk-low",
    "Extreme greed": "text-q-risk-low",
}

/** Where the market sits between fear and greed, and the four readings behind it. */
export default function MarketMood({ mood }: { mood: Mood }) {
    return (
        <Panel id="fear-greed" title="Fear & greed"
            description={`Across ${mood.stocks.toLocaleString("en-IN")} tracked NSE stocks`}
            info="The average of up to four readings, each from 0 (fearful) to 100 (greedy): how many stocks rose today, how many trade above their 200-day average, stocks near 52-week highs against those near lows, and the middle stock's 14-day RSI. A reading is left out when too few stocks have its number. It describes the mood; it doesn't predict where prices go.">
            <div className="p-4 pt-2">
            <div className="flex items-baseline gap-2">
                <span className="font-display text-3xl font-semibold tabular-nums text-foreground">{mood.score}</span>
                <span className={cn("text-sm font-semibold", ZONE_TONE[mood.zone])}>{mood.zone}</span>
            </div>
            <div className="relative mt-3 h-2 rounded-full bg-gradient-to-r from-q-risk-high via-q-warning to-q-risk-low"
                role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={mood.score} aria-valuetext={`${mood.score}, ${mood.zone}`} aria-label="Fear and greed">
                <span className="absolute top-1/2 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-2 ring-card"
                    style={{ left: `${mood.score}%` }} aria-hidden="true" />
            </div>
            <div className="mt-1 flex justify-between text-[11px] text-muted-foreground" aria-hidden="true">
                <span>Fear</span><span>Greed</span>
            </div>
            <ul className="mt-4 space-y-2">
                {mood.parts.map(p => (
                    <li key={p.label} className="text-xs">
                        <div className="flex justify-between gap-3">
                            <span className="font-medium text-foreground">{p.label}</span>
                            <span className="tabular-nums text-muted-foreground">{p.score}</span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">{p.detail}</p>
                    </li>
                ))}
            </ul>
            </div>
        </Panel>
    )
}
