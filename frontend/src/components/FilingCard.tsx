import { FileText } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import api from "@/lib/api"
import { timeAgo } from "@/lib/utils"

interface Filing {
    url: string | null
    updated_at: string | null
    chars: number
}

/** Show the published earnings transcript used for research. */
export default function FilingCard({ ticker }: { ticker: string }) {
    const key = ["filing", ticker]

    const { data: filing } = useQuery({
        queryKey: key,
        queryFn: async () => (await api.get<Filing>(`/stocks/${ticker}/filing`)).data,
        enabled: !!ticker,
    })

    return (
        <section aria-labelledby="filing-heading" className="rounded-xl border border-border/60 bg-card">
            <div className="flex items-center gap-2 border-b border-border px-4 pt-3 pb-2">
                <FileText className="text-muted-foreground size-4" aria-hidden="true" />
                <h2 id="filing-heading" className="text-sm font-semibold text-foreground">Earnings-call transcript</h2>
            </div>
            <div className="p-4 space-y-3 text-sm">
                <p className="text-muted-foreground">
                    The research uses exchange transcripts added automatically from NSE and BSE.
                </p>
                {filing?.url && (
                    <div className="space-y-1">
                        <a href={filing.url} target="_blank" rel="noreferrer" className="block truncate text-primary hover:underline">
                            {filing.url}
                        </a>
                        <div className="flex items-center justify-between text-muted-foreground">
                            <span>{filing.updated_at && `Added ${timeAgo(filing.updated_at)}`}</span>
                        </div>
                    </div>
                )}
                {filing && !filing.url && <p className="text-muted-foreground">No exchange transcript is available yet.</p>}
            </div>
        </section>
    )
}
