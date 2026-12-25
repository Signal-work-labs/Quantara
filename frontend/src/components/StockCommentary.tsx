import { useQuery } from "@tanstack/react-query"
import { ArrowDownRight, ArrowUpRight } from "lucide-react"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import api from "@/lib/api"

interface CommentaryLine {
    title: string
    message: string
    mood: "positive" | "negative"
}

/** Plain-English lines on what stands out against the stock's sector, each with the figures behind it. */
export default function StockCommentary({ ticker }: { ticker: string }) {
    const { data, isLoading, isError } = useQuery({
        queryKey: ["commentary", ticker],
        queryFn: async () => (await api.get<CommentaryLine[]>(`/stocks/${ticker}/commentary`)).data,
        enabled: !!ticker,
        staleTime: 15 * 60 * 1000,
        retry: false,
    })
    const lines = Array.isArray(data) ? data : []
    return (
        <Panel id="commentary" info="Only figures clearly better or worse than the industry median are shown. Close calls are left out." title="What stands out" description="Its figures against the median of its industry, or its sector when the industry is small; close calls are left out">
            {isLoading ? <PanelSkeleton rows={3} /> : isError ? <PanelMessage>Couldn't load this right now.</PanelMessage>
                : !lines.length ? <PanelMessage>Nothing stands out against its peers, or its figures aren't in yet.</PanelMessage> : (
                <ul className="divide-y divide-border/60 px-4 pb-2">
                    {lines.map(l => {
                        const good = l.mood === "positive"
                        const Icon = good ? ArrowUpRight : ArrowDownRight
                        return (
                            <li key={l.title} className="flex gap-3 py-3">
                                <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${good ? "text-q-risk-low" : "text-q-risk-high"}`} />
                                <div className="min-w-0">
                                    <p className="text-sm font-medium">
                                        {l.title}<span className="sr-only">{good ? " (good sign)" : " (watch out)"}</span>
                                    </p>
                                    <p className="text-xs leading-relaxed text-muted-foreground mt-0.5">{l.message}</p>
                                </div>
                            </li>
                        )
                    })}
                </ul>
            )}
        </Panel>
    )
}
