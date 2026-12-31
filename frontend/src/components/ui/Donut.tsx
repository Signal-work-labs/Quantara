import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts"

const COLOURS = [1, 2, 3, 4, 5, 6].map(n => `hsl(var(--chart-${n}))`)

/** Shares of a whole as a ring with a legend beside it. The six largest get their own colour; the rest are "Other". */
export default function Donut({ label, segments }: { label: string; segments: { name: string; share: number }[] }) {
    const positive = segments.filter(s => s.share > 0)
    const other = positive.filter(s => s.name === "Other").reduce((t, s) => t + s.share, 0)  // fold a given "Other" into ours
    const sorted = positive.filter(s => s.name !== "Other").sort((a, b) => b.share - a.share)
    const top = sorted.length + (other > 0 ? 1 : 0) > 6 ? sorted.slice(0, 5) : sorted
    const rest = other + sorted.slice(top.length).reduce((t, s) => t + s.share, 0)
    const shown = rest > 0 ? [...top, { name: "Other", share: rest }] : top
    if (shown.length === 0) return null
    return (
        <figure className="flex max-w-md items-center gap-4 p-4 pt-2">
            <div className="size-28 shrink-0" aria-hidden="true">
                <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                        <Pie data={shown} dataKey="share" nameKey="name" innerRadius="62%" outerRadius="100%" paddingAngle={1} stroke="none" isAnimationActive={false}>
                            {shown.map((s, i) => <Cell key={s.name} fill={COLOURS[i]} />)}
                        </Pie>
                    </PieChart>
                </ResponsiveContainer>
            </div>
            <figcaption className="min-w-0 flex-1">
                <span className="sr-only">{label}</span>
                <ul className="space-y-1 text-sm">
                    {shown.map((s, i) => (
                        <li key={s.name} className="flex items-center gap-2">
                            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: COLOURS[i] }} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{s.name}</span>
                            <span className="tabular-nums text-xs text-muted-foreground">{s.share.toFixed(1)}%</span>
                        </li>
                    ))}
                </ul>
            </figcaption>
        </figure>
    )
}
