import { useQuery } from "@tanstack/react-query"
import Panel from "@/components/Panel"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import api from "@/lib/api"
import { cleanTickerDisplay } from "@/lib/currency"
import { withRupee } from "@/lib/format"

interface Segment { name: string; revenue: string; growth: string; margin: string }
interface Kpi { name: string; value: string; change: string }
interface CallFigures { quarter: string; filed_at: string; pdf_url: string; segments: Segment[]; kpis: Kpi[] }

/** Rows by name (case and spacing ignored), quarters oldest to newest; the newest call's spelling names the row.
 *  shortcut: a segment the company renames shows as two rows; merge by hand-made aliases if that gets common. */
function pivot<T extends { name: string }>(calls: CallFigures[], pick: (c: CallFigures) => T[]) {
    const key = (n: string) => n.toLowerCase().replace(/\s+/g, " ").trim()
    const names = new Map<string, string>()
    for (const c of calls) for (const r of pick(c)) if (!names.has(key(r.name))) names.set(key(r.name), r.name)
    const quarters = [...calls].reverse()
    return {
        quarters,
        rows: [...names].map(([k, name]) => ({ name, cells: quarters.map(q => pick(q).find(r => key(r.name) === k)) })),
    }
}

function FigureTable<T extends { name: string }>({ label, first, calls, pick, main, sub }: {
    label: string; first: string; calls: CallFigures[]; pick: (c: CallFigures) => T[]; main: (r: T) => string; sub: (r: T) => string
}) {
    const { quarters, rows } = pivot(calls, pick)
    if (!rows.length) return null
    return (
        <Table label={label} className="mb-2">
            <THead><tr>
                <Th sticky>{first}</Th>
                {quarters.map(q => <Th key={q.pdf_url} numeric><a href={q.pdf_url} target="_blank" rel="noreferrer" className="hover:text-primary">{q.quarter}</a></Th>)}
            </tr></THead>
            <TBody>{rows.map(r => (
                <Tr key={r.name}>
                    <Td sticky rowHeader>{r.name}</Td>
                    {r.cells.map((c, i) => (
                        <Td key={quarters[i].pdf_url} numeric>
                            {c && main(c) ? main(c) : "–"}
                            {c && sub(c) && <div className="text-xs text-muted-foreground">{sub(c)}</div>}
                        </Td>
                    ))}
                </Tr>
            ))}</TBody>
        </Table>
    )
}

/** Segment revenue and operating numbers across quarters, from the stock's earnings-call summaries. Hidden until there's one. */
export default function SegmentHistory({ ticker }: { ticker: string }) {
    const { data } = useQuery({
        queryKey: ["segment-history", ticker],
        queryFn: async () => (await api.get<CallFigures[]>(`/market/segments/${encodeURIComponent(ticker)}`)).data,
        staleTime: 60 * 60 * 1000,
        retry: false,
    })
    const calls = Array.isArray(data) ? data : []
    if (!calls.length) return null
    const name = cleanTickerDisplay(ticker)
    return (
        <Panel id="segments" info="Read by AI from each call's transcript, so a figure can be misread. The quarter link opens the transcript to check it." title="Segments by quarter"
            description="As each earnings call stated them, read by AI.">
            <FigureTable label={`${name} segments by quarter`} first="Segment" calls={calls} pick={c => c.segments ?? []}
                main={r => withRupee(r.revenue)} sub={r => [r.growth, r.margin].filter(Boolean).join(" · ")} />
            <FigureTable label={`${name} operating numbers by quarter`} first="Operating number" calls={calls} pick={c => c.kpis ?? []}
                main={r => withRupee(r.value)} sub={r => withRupee(r.change)} />
        </Panel>
    )
}
