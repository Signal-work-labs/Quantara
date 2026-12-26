import { useState } from "react"
import { Pencil, Trash2 } from "lucide-react"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Input, InputGroup } from "@/components/ui/field"
import { Notice } from "@/components/ui/feedback"
import { Select } from "@/components/ui/select"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { type AssetKind, type OtherAsset, useDeleteAsset, useOtherAssets, useSaveAsset } from "@/hooks/usePortfolios"
import { apiErrorDetail } from "@/lib/api"
import { money } from "@/lib/money"
import { fullDay } from "@/lib/format"

const KINDS: { value: AssetKind; label: string }[] = [
    { value: "fd", label: "Fixed deposit" }, { value: "ppf", label: "PPF" }, { value: "epf", label: "EPF" },
    { value: "gold", label: "Gold" }, { value: "cash", label: "Cash" },
]
const GROWS = new Set<AssetKind>(["fd", "ppf", "epf"])
const today = () => new Date().toISOString().slice(0, 10)
const blank = { kind: "fd" as AssetKind, name: "", amount: "", as_of: today(), rate_pct: "", matures_on: "" }

/** On the Portfolios page: savings held outside the app (FDs, PPF, EPF, gold, cash), so net worth covers everything. */
export default function OtherAssets() {
    const { data, isLoading, isError, refetch } = useOtherAssets()
    const save = useSaveAsset(), remove = useDeleteAsset()
    const [form, setForm] = useState(blank)
    const [editing, setEditing] = useState<number | null>(null)
    const assets = Array.isArray(data?.assets) ? data.assets : []
    const set = (k: keyof typeof blank) => (v: string) => setForm(f => ({ ...f, [k]: v }))
    const edit = (a: OtherAsset) => {
        setEditing(a.id)
        setForm({ kind: a.kind, name: a.name, amount: String(a.amount), as_of: a.as_of, rate_pct: a.rate_pct == null ? "" : String(a.rate_pct),
            matures_on: a.matures_on ?? "" })
    }
    const reset = () => { setEditing(null); setForm({ ...blank, as_of: today() }) }
    const submit = (e: React.FormEvent) => {
        e.preventDefault()
        save.mutate({ id: editing ?? undefined, kind: form.kind, name: form.name.trim(), amount: Number(form.amount), as_of: form.as_of,
            rate_pct: GROWS.has(form.kind) && form.rate_pct !== "" ? Number(form.rate_pct) : null,
            matures_on: GROWS.has(form.kind) && form.matures_on ? form.matures_on : null }, { onSuccess: reset })
    }

    return (
        <Panel id="other-assets" info="Deposits grow at their rate until they mature (Slack reminds you a week before); gold follows the gold price. They count in your net worth and asset mix, not in the rebalancing plan. Counted in your net worth and asset mix, but not priced from the market. Deposits grow at the rate you enter." title="Other savings"
            description="FDs, PPF, EPF, gold and cash held outside these portfolios.">
            {isLoading ? <PanelSkeleton rows={2} /> : (
                <div className="p-4 space-y-4">
                    {isError && <Notice tone="error" onRetry={() => void refetch()}>Couldn't load your other savings.</Notice>}
                    {assets.length > 0 && (
                        <Table className="-mx-4 w-[calc(100%+2rem)]">
                            <THead><tr><Th>Saving</Th><Th numeric>Value now</Th><Th className="w-20"><span className="sr-only">Actions</span></Th></tr></THead>
                            <TBody>
                                {assets.map(a => (
                                    <Tr key={a.id}>
                                        <Td rowHeader>
                                            {a.name}
                                            <span className="block text-xs text-muted-foreground">
                                                {KINDS.find(k => k.value === a.kind)?.label} · {money(a.amount, "INR")} on {fullDay(a.as_of)}{a.rate_pct != null && GROWS.has(a.kind) ? ` at ${a.rate_pct}% a year` : ""}
                                                {a.matures_on && GROWS.has(a.kind) && ` · ${a.matures_on < today() ? "matured" : "matures"} ${fullDay(a.matures_on)}`}
                                                {a.kind === "gold" && (a.tracks_gold ? " · at today's gold price" : " · as entered (no gold price for that date)")}
                                            </span>
                                        </Td>
                                        <Td numeric>{money(a.value, "INR")}</Td>
                                        <Td className="text-right whitespace-nowrap">
                                            <Button variant="ghost" size="icon-sm" onClick={() => edit(a)} aria-label={`Edit ${a.name}`}><Pencil aria-hidden="true" /></Button>
                                            <Button variant="ghost" size="icon-sm" onClick={() => remove.mutate(a.id)} aria-label={`Delete ${a.name}`}><Trash2 aria-hidden="true" /></Button>
                                        </Td>
                                    </Tr>
                                ))}
                            </TBody>
                        </Table>
                    )}
                    <form onSubmit={submit} className="flex flex-wrap items-end gap-2 text-sm" aria-label={editing ? "Edit saving" : "Add a saving"}>
                        <Select aria-label="Kind" size="sm" className="w-36" value={form.kind} onValueChange={set("kind")} options={KINDS} />
                        <Input aria-label="Name" className="h-8 w-40" required maxLength={100} placeholder="Name, e.g. SBI FD" value={form.name} onChange={e => set("name")(e.target.value)} />
                        <InputGroup aria-label="Amount" prefix="₹" className="w-36" type="number" inputMode="decimal" min={0} step="any" required placeholder="Balance" value={form.amount} onChange={e => set("amount")(e.target.value)} />
                        <Input aria-label="Balance on" className="h-8 w-40" type="date" required max={today()} value={form.as_of} onChange={e => set("as_of")(e.target.value)} />
                        {GROWS.has(form.kind) && <Input aria-label="Matures on" title="Matures on (optional)" className="h-8 w-40" type="date" min={form.as_of} value={form.matures_on} onChange={e => set("matures_on")(e.target.value)} />}
                        {GROWS.has(form.kind) && <InputGroup aria-label="Interest a year" suffix="%" className="w-28" type="number" inputMode="decimal" min={0} max={20} step="any" placeholder="Rate" value={form.rate_pct} onChange={e => set("rate_pct")(e.target.value)} />}
                        <Button type="submit" size="sm" loading={save.isPending}>{editing ? "Save" : "Add"}</Button>
                        {editing && <Button type="button" variant="ghost" size="sm" onClick={reset}>Cancel</Button>}
                    </form>
                    {(save.isError || remove.isError) && <p role="alert" className="text-xs text-q-risk-high">{apiErrorDetail(save.error ?? remove.error) ?? "Couldn't save that"}</p>}
                </div>
            )}
        </Panel>
    )
}
