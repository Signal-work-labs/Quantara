import { useState, type FormEvent } from "react"
import { investor } from "@/lib/verdict"
import { Link } from "react-router-dom"
import { AlertTriangle, CheckCircle2 } from "lucide-react"
import AdviceNotice from "@/components/AdviceNotice"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Field, InputGroup } from "@/components/ui/field"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { usePortfolioBalance, useSaveTargetMix, type PortfolioBalance, type TargetMix } from "@/hooks/usePortfolios"
import { apiErrorDetail } from "@/lib/api"
import { money } from "@/lib/money"
import { cn } from "@/lib/utils"
import { WHERE, fundName, shortDay } from "@/lib/format"

const CLASSES = ["equity", "debt", "cash", "gold"] as const
// same colours as the mix on Home
const BAR = { equity: "bg-primary", debt: "bg-primary/45", cash: "bg-muted-foreground/50", gold: "bg-q-warning" }
const OVERLAP_HIGH = 50  // OVERLAP_FLAG_PCT in the backend

/** Your mix against your target, what looks lopsided, and what to sell and add to get back on target.
 *  `id="all"`: every portfolio as one, a stock held in several counted once. */
export default function BalanceCheck({ id }: { id: number | "all" }) {
    const [newMoney, setNewMoney] = useState(0)
    const [draft, setDraft] = useState("")
    const [editing, setEditing] = useState(false)
    const { data, isLoading, isError } = usePortfolioBalance(id, newMoney)
    const ok = data?.flags && data.mix && data.target && data.plan
    return (
        <Panel id={`balance-${id}`} info="It also flags Avoid ratings and stocks you hold in more than one portfolio. Default limits: one company up to 20% of the portfolio, one sector up to 35%, counting stocks inside funds. Use Change target to set your own mix and limits." title={id === "all" ? "Balance across all portfolios" : "Balance check"}
            description="Your mix against your target, and what's over your limits."
            action={ok && !editing ? <Button variant="outline" size="xs" onClick={() => setEditing(true)}>Change target</Button> : undefined}>
            {isLoading ? <PanelSkeleton rows={2} />
                : isError || !ok ? <div className="p-4"><Notice tone="error">Couldn't check this portfolio's balance.</Notice></div>
                : (
                    <div className="p-4 space-y-5">
                        {editing ? <TargetForm target={data.target} onDone={() => setEditing(false)} /> : <Mix data={data} />}
                        <Flags data={data} />
                        <Exposures data={data} />
                        <Overlaps data={data} />
                        <div className="space-y-3 pt-4 border-t border-border">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <h3 className="text-sm font-semibold text-foreground">Rebalancing plan</h3>
                                <form className="flex items-center gap-2 text-sm text-muted-foreground"
                                    onSubmit={e => { e.preventDefault(); setNewMoney(Math.max(0, Number(draft) || 0)) }}>
                                    <label htmlFor={`new-money-${id}`}>Adding new money?</label>
                                    <InputGroup id={`new-money-${id}`} prefix="₹" type="number" inputMode="decimal" min={0} step="any" value={draft} placeholder="0"
                                        onChange={e => setDraft(e.target.value)} className="w-32" />
                                    <Button type="submit" size="sm" variant="outline">Update plan</Button>
                                </form>
                            </div>
                            <Plan data={data} newMoney={newMoney} />
                        </div>
                        <AdviceNotice />
                    </div>
                )}
        </Panel>
    )
}

function Mix({ data }: { data: PortfolioBalance }) {
    const t = data.target
    return (
        <div className="space-y-3">
            {Object.entries(data.mix).map(([currency, mix]) => (
                <div key={currency} className="space-y-1.5">
                    {Object.keys(data.mix).length > 1 && <p className="text-xs text-muted-foreground">{currency}</p>}
                    <div className="flex h-2 rounded-full overflow-hidden bg-muted" aria-hidden="true">
                        {CLASSES.filter(c => mix[c]).map(c => <div key={c} className={BAR[c]} style={{ width: `${mix[c]}%` }} />)}
                    </div>
                    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
                        {CLASSES.map(c => (
                            <div key={c}>
                                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground capitalize">
                                    <span className={`size-2 rounded-full ${BAR[c]}`} aria-hidden="true" />{c}
                                </dt>
                                <dd className="tabular-nums">{Math.round(mix[c] ?? 0)}% <span className="text-xs text-muted-foreground">target {t[c]}%</span></dd>
                            </div>
                        ))}
                    </dl>
                </div>
            ))}
            <p className="text-xs text-muted-foreground">
                {t.is_default
                    ? <>Target is {t.basis ?? `the starting point for ${investor(data.risk_level ?? "Moderate")}`}; change it to your own. </>
                    : "Your saved target, used for every portfolio. "}
                Limits: one company {t.max_stock}%, one sector {t.max_sector}%.
                {!data.risk_level && <> Set your risk profile on the <Link to="/account" className="underline">Account</Link> page to also check Avoid ratings.</>}
            </p>
        </div>
    )
}

/** "Example Fund - Direct Plan - Growth" -> "Example Fund": the plan and option don't help here. */

function Overlaps({ data }: { data: PortfolioBalance }) {
    const pairs = data.overlaps ?? []
    if (!pairs.length) return null
    return (
        <div className="space-y-2 pt-4 border-t border-border">
            <h3 className="text-sm font-semibold text-foreground">How alike your funds are</h3>
            <ul className="space-y-1.5 text-sm">
                {pairs.map(o => (
                    <li key={`${o.fund_a}|${o.fund_b}`} className="flex justify-between gap-3">
                        <span className="min-w-0">
                            {fundName(o.fund_a)} and {fundName(o.fund_b)}
                            <span className="block text-xs text-muted-foreground">Both own {o.shared.join(", ")}</span>
                        </span>
                        <span className={cn("tabular-nums shrink-0", o.pct >= OVERLAP_HIGH && "text-q-warning font-semibold")}>{o.pct.toFixed(1)}%</span>
                    </li>
                ))}
            </ul>
            <p className="text-xs text-muted-foreground">
                The share of each fund in the same stocks: for every stock both own, the smaller of its two weights, added up.
                Over {OVERLAP_HIGH}%, the second fund adds little spread.
            </p>
        </div>
    )
}

function Exposures({ data }: { data: PortfolioBalance }) {
    const rows = data.exposures ?? []
    const counted = data.funds_looked_through ?? [], missing = data.funds_not_looked_through ?? []
    if (!rows.length || (!counted.length && !missing.length)) return null  // no funds: the holdings table already says it
    return (
        <div className="space-y-2 pt-4 border-t border-border">
            <h3 className="text-sm font-semibold text-foreground">Biggest exposures, counting what your funds own</h3>
            <Table className="-mx-4 w-[calc(100%+2rem)]">
                <THead><tr><Th>Company</Th><Th numeric>Direct</Th><Th numeric>Through funds</Th><Th numeric>Share</Th></tr></THead>
                <TBody>
                    {rows.map(e => (
                        <Tr key={e.ticker ?? e.name}>
                            <Td rowHeader>
                                {e.ticker ? <Link to={`/research/${e.ticker}`} className="text-foreground hover:text-primary">{e.name}</Link> : e.name}
                                {e.funds.length > 0 && <span className="block text-xs text-muted-foreground">via {e.funds.map(fundName).join(", ")}</span>}
                            </Td>
                            <Td numeric>{e.direct ? money(e.direct, "INR") : "—"}</Td>
                            <Td numeric>{e.via_funds ? money(e.via_funds, "INR") : "—"}</Td>
                            <Td numeric>{e.pct.toFixed(1)}%</Td>
                        </Tr>
                    ))}
                </TBody>
            </Table>
            <p className="text-xs text-muted-foreground">
                {counted.length > 0 && <>Counts what {counted.length} fund{counted.length === 1 ? "" : "s"} own{counted.length === 1 ? "s" : ""}
                    {data.holdings_as_of && <>, from portfolios published for {shortDay(data.holdings_as_of)} {data.holdings_as_of.slice(0, 4)}</>}, via Groww. Funds also
                    split the mix: a hybrid fund's bonds count as debt. </>}
                {missing.length > 0 && <>Not yet looked through: {missing.map(fundName).join(", ")}. Holdings are fetched in the background within about 15 minutes.</>}
            </p>
        </div>
    )
}

function Flags({ data }: { data: PortfolioBalance }) {
    if (data.flags.length === 0) return (
        <p className="flex items-center gap-2 text-sm text-q-risk-low">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" /> Nothing stands out: on target.
        </p>
    )
    return (
        <ul className="space-y-3">
            {data.flags.map((f, i) => (
                <li key={i} className="flex gap-2 text-sm">
                    <AlertTriangle className="size-4 shrink-0 mt-0.5 text-q-warning" aria-hidden="true" />
                    <div className="min-w-0">
                        <p className="font-medium text-foreground">
                            {f.ticker ? <Link to={`/research/${f.ticker}`} className="hover:underline">{f.title}</Link> : f.title}
                        </p>
                        <p className="text-muted-foreground">
                            {f.detail}
                            {f.amount ? <> <span className="tabular-nums text-foreground whitespace-nowrap">About {money(f.amount, f.currency)}</span>.</> : null}
                        </p>
                    </div>
                </li>
            ))}
        </ul>
    )
}

function Plan({ data, newMoney }: { data: PortfolioBalance; newMoney: number }) {
    const sells = data.plan.filter(t => t.action === "sell")
    const adds = data.plan.filter(t => t.action === "add")
    if (!data.plan.length) return (
        <p className="text-sm text-muted-foreground">
            Nothing to move: every part of the mix is within 5 points of your target. Enter new money above to see where it should go.
        </p>
    )
    const gain = sells.reduce((s, t) => s + (t.gain ?? 0), 0)
    return (
        <div className="space-y-3 text-sm">
            {sells.length > 0 && (
                <div>
                    <p className="text-xs font-medium text-muted-foreground mb-1">Sell</p>
                    <ul className="divide-y divide-border">
                        {sells.map(t => (
                            <li key={t.ticker} className="flex flex-wrap justify-between gap-x-4 py-1.5">
                                <span className="min-w-0">
                                    <Link to={`/research/${t.ticker}`} className="font-medium text-foreground hover:underline">{t.name}</Link>
                                    <span className="text-muted-foreground"> · {t.reason}{t.held_in && t.held_in.length > 0 && ` · in ${t.held_in.join(", ")}`}</span>
                                </span>
                                <span className="tabular-nums whitespace-nowrap">
                                    {t.shares != null && <span className="font-medium text-foreground">{t.shares} {t.shares === 1 ? "share" : "shares"} · </span>}
                                    {t.shares != null && "about "}{money(t.amount, t.currency)}
                                    {t.gain !== null && <span className="text-xs text-muted-foreground"> ({t.gain < 0 ? "loss" : "gain"} {money(Math.abs(t.gain), t.currency)})</span>}
                                </span>
                                {(t.short_term_gain != null || t.wait_until) && (
                                    <span className="basis-full text-xs text-muted-foreground">
                                        {t.short_term_gain != null && `Short-term ${money(t.short_term_gain, t.currency, true)} · long-term ${money(t.long_term_gain ?? 0, t.currency, true)}`}
                                        {t.wait_until && <span className="text-q-warning"> · part turns long-term on {shortDay(t.wait_until)}: waiting cuts its tax from 20% to 12.5%</span>}
                                    </span>
                                )}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">
                    Add{newMoney > 0 ? ` (your ${money(newMoney, "INR")}${sells.length ? " plus what you sell" : ""})` : ""}
                </p>
                <ul className="divide-y divide-border">
                    {adds.map(t => (
                        <li key={t.asset_class} className="flex flex-wrap justify-between gap-x-4 py-1.5">
                            <span><span className="font-medium text-foreground capitalize">{t.asset_class}</span>
                                <span className="text-muted-foreground"> · {WHERE[t.asset_class as keyof typeof WHERE] ?? ""}</span></span>
                            <span className="tabular-nums whitespace-nowrap">{money(t.amount, t.currency)}</span>
                        </li>
                    ))}
                </ul>
            </div>
            {sells.length > 0 && (data.plan_tax != null ? (
                <p className="text-xs text-muted-foreground">
                    From your tradebook: selling all of this realises about {money(Math.abs(gain), "INR")} of {gain < 0 ? "losses" : "gains"} and adds
                    about <span className="tabular-nums text-foreground">{money(data.plan_tax, "INR")}</span> to this year's tax
                    {data.exemption_left != null && <> ({money(data.exemption_left, "INR")} of long-term gains is still tax-free this year)</>}. Includes 4% cess; surcharge isn't.
                </p>
            ) : (
                <p className="text-xs text-muted-foreground">
                    Selling realises about {money(Math.abs(gain), "INR")} of {gain < 0 ? "losses" : "gains"} before tax. Short-term gains (held under a year)
                    are taxed at 20%; long-term gains above ₹1.25 lakh a year at 12.5%.{" "}
                    {sells.some(t => t.short_term_gain == null)
                        ? "Without buy dates for every sale the app assumes they're short-term: import your tradebook for real figures."
                        : ""}
                </p>
            ))}
        </div>
    )
}

function TargetForm({ target, onDone }: { target: TargetMix; onDone: () => void }) {
    const [form, setForm] = useState<TargetMix>(target)
    const save = useSaveTargetMix()
    const sum = CLASSES.reduce((s, c) => s + (Number(form[c]) || 0), 0)
    const set = (key: keyof TargetMix) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [key]: e.target.value === "" ? 0 : Number(e.target.value) }))
    const submit = (e: FormEvent) => {
        e.preventDefault()
        save.mutate({ ...form, is_default: undefined }, { onSuccess: onDone })
    }
    return (
        <form onSubmit={submit} className="space-y-3" aria-label="Target mix">
            <p className="text-sm text-foreground">Your target, used for every portfolio</p>
            <div className="flex flex-wrap gap-4 text-sm">
                {CLASSES.map(c => (
                    <Field key={c} label={<span className="capitalize">{c}</span>} className="w-24">
                        <InputGroup suffix="%" type="number" inputMode="decimal" min={0} max={100} step="any" value={form[c]} onChange={set(c)} />
                    </Field>
                ))}
                <span className="self-end pb-1.5" aria-live="polite"><Badge variant={sum === 100 ? "positive" : "negative"}>Total {sum}%</Badge></span>
            </div>
            <div className="flex flex-wrap gap-4 text-sm">
                <Field label="Max in one company" className="w-40">
                    <InputGroup suffix="%" type="number" inputMode="decimal" min={5} max={100} step="any" value={form.max_stock} onChange={set("max_stock")} />
                </Field>
                <Field label="Max in one sector" className="w-40">
                    <InputGroup suffix="%" type="number" inputMode="decimal" min={10} max={100} step="any" value={form.max_sector} onChange={set("max_sector")} />
                </Field>
            </div>
            {save.isError && <Notice tone="error">{apiErrorDetail(save.error) ?? "Couldn't save the target."}</Notice>}
            <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={sum !== 100} loading={save.isPending}>Save target</Button>
                <Button type="button" size="sm" variant="outline" onClick={onDone}>Cancel</Button>
                {!target.is_default && (
                    <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null, { onSuccess: onDone })}>
                        Reset to risk profile default
                    </Button>
                )}
            </div>
        </form>
    )
}
