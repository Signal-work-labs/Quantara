import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts"

const COLOURS = [1, 2, 3, 4, 5, 6].map(n => `hsl(var(--chart-${n}))`)

/** Shares of a whole as a ring with a legend beside it. The six largest get their own colour; the rest are "Other". */
export default function Donut({ label, segments }: { label: string; segments: { name: string; share: number }[] }) {
    const sorted = [...segments].filter(s => s.share > 0).sort((a, b) => b.share - a.share)
    const shown = sorted.length > 6 ? [...sorted.slice(0, 5), { name: "Other", share: sorted.slice(5).reduce((t, s) => t + s.share, 0) }] : sorted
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
