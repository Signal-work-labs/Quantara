import { useState } from "react"
import { Download, Trash2 } from "lucide-react"
import Panel from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { SkeletonRows } from "@/components/ui/feedback"
import { Field, Input } from "@/components/ui/field"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { lakhs, useDeleteSnapshot, useSaveSnapshot, useSnapshots, type Snapshot, type Strategy } from "@/hooks/useProtection"
import { fullDay } from "@/lib/format"

function csv(rows: Snapshot[]): string {
    const cell = (x: string | number) => (typeof x === "string" && /[",\n]/.test(x) ? `"${x.replaceAll('"', '""')}"` : String(x))
    const head = ["Name", "Saved on", "Score", "Rating", "Life gap", "Health gap", "Premium a year"]
    return [head, ...rows.map(r => [r.name, r.saved_on, r.score, r.rating, r.life_gap, r.health_gap, r.annual_premium])].map(r => r.map(cell).join(",")).join("\n")
}

/** Dated snapshots of the score, gaps and premium, to see the effect of buying cover over time. */
export default function History({ strategy }: { strategy: Strategy }) {
    const { data: snaps = [], isLoading } = useSnapshots()
    const save = useSaveSnapshot()
    const remove = useDeleteSnapshot()
    const [name, setName] = useState("")
    const today: Snapshot = {
        id: "now", name: "Today", saved_on: new Date().toISOString().slice(0, 10), score: strategy.score, rating: strategy.rating,
        life_gap: strategy.life.gap, health_gap: strategy.health.gap + (strategy.parents_health?.gap ?? 0), annual_premium: strategy.affordability.estimated_annual_premium,
    }
    const download = () => {
        const url = URL.createObjectURL(new Blob([csv([today, ...snaps])], { type: "text/csv" }))
        const a = Object.assign(document.createElement("a"), { href: url, download: `insurance-cover-history-${today.saved_on}.csv` })
        a.click()
        URL.revokeObjectURL(url)
    }
    return (
        <Panel id="history" title="History" description="Save a snapshot before and after you buy cover to see the gaps close."
            action={<Button variant="outline" size="sm" onClick={download}><Download aria-hidden="true" />CSV</Button>}>
            <form className="flex flex-wrap items-end gap-2 px-4 pb-3" onSubmit={e => { e.preventDefault(); if (name.trim()) save.mutate(name.trim(), { onSuccess: () => setName("") }) }}>
                <Field label="Snapshot name" className="min-w-48 flex-1">
                    <Input value={name} onChange={e => setName(e.target.value)} maxLength={200} required placeholder="e.g. Before buying term cover" />
                </Field>
                <Button type="submit" variant="outline" loading={save.isPending}>Save snapshot</Button>
            </form>
            {isLoading ? <SkeletonRows rows={2} /> : (
                <Table>
                    <THead><tr><Th>Snapshot</Th><Th numeric>Score</Th><Th numeric>Life gap</Th><Th numeric>Health gap</Th><Th numeric>Premium a year</Th><Th><span className="sr-only">Delete</span></Th></tr></THead>
                    <TBody>
                        {[today, ...snaps].map(s => (
                            <Tr key={s.id}>
                                <Td rowHeader><span className="font-medium text-foreground">{s.name}</span><span className="block whitespace-nowrap text-xs text-muted-foreground">{fullDay(s.saved_on)}</span></Td>
                                <Td numeric>{s.score} <span className="text-xs text-muted-foreground">{s.rating}</span></Td>
                                <Td numeric>{s.life_gap ? lakhs(s.life_gap) : "—"}</Td>
                                <Td numeric>{s.health_gap ? lakhs(s.health_gap) : "—"}</Td>
                                <Td numeric>{lakhs(s.annual_premium)}</Td>
                                <Td align="right">{s.id !== "now" &&
                                    <Button variant="ghost" size="icon-sm" aria-label={`Delete ${s.name}`} onClick={() => remove.mutate(s.id)}><Trash2 aria-hidden="true" /></Button>}</Td>
                            </Tr>
                        ))}
                    </TBody>
                </Table>
            )}
        </Panel>
    )
}
