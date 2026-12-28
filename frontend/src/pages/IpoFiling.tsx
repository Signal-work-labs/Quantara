import { useState, type ReactNode } from "react"
import { Link, useParams } from "react-router-dom"
import { Check, ChevronLeft, CircleHelp, ThumbsUp, TriangleAlert, X } from "lucide-react"
import LotCalculator from "@/components/LotCalculator"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Notice } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useIpoFiling, useListedIpos, useMarketEvents, type IpoFiling as Filing } from "@/hooks/useMarketEvents"
import { apiErrorDetail } from "@/lib/api"
import { day } from "@/lib/format"
import { inScale, scaleOf, upperPrice, valuation } from "@/lib/ipo"

const page = (n?: number) => (n ? `Prospectus p. ${n}` : undefined)
const shown = (v: string | null | undefined) => v ?? "—"

/** An upcoming IPO from its red herring prospectus on SEBI, which the server can read while NSE's IPO pages refuse it. */
export default function IpoFiling() {
    const { id = "" } = useParams()
    const { data, isLoading, error } = useIpoFiling(id)
    return (
        <div className="mx-auto max-w-[1100px] space-y-6 p-4 md:p-6">
            <Link to="/ipos" className="inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline"><ChevronLeft className="size-4" aria-hidden="true" />All IPOs</Link>
            {isLoading && <Panel id="ipo-filing" title="Reading the prospectus…"><PanelSkeleton rows={6} /></Panel>}
            {error && <Notice tone="error" title="Couldn't read this prospectus">{apiErrorDetail(error) ?? "Please try again later."}</Notice>}
            {data && Array.isArray(data.timeline) && data.offer && <FilingBody f={data} />}
        </div>
    )
}

function FilingBody({ f }: { f: Filing }) {
    const { id = "" } = useParams()
    const { data: events } = useMarketEvents()
    const { data: listed } = useListedIpos()
    // The price band (or, once listed, the issue price) when the app knows it; otherwise the reader types it
    const known = upperPrice(events?.ipos?.find(o => o.filing_id === id)?.price) ?? (Array.isArray(listed) && f.listed ? listed.find(l => l.symbol === f.listed?.symbol)?.issue_price : undefined)
    const [typed, setTyped] = useState<string | null>(null)
    const price = typed ?? (known ? String(known) : "")
    const unit = scaleOf(f.amount_unit) ? `, in ₹ ${scaleOf(f.amount_unit)}` : ", in ₹"
    const amount = (v: string | null) => inScale(v, f.amount_unit)
    const facts: [string, ReactNode][] = [
        ["Exchanges", f.exchanges?.length ? `${f.exchanges.join(" and ")}${f.sme ? " (SME platform)" : ""}` : "—"],
        ["Face value", f.face_value ? `₹${f.face_value} a share` : "—"],
        ["Fresh issue", [f.offer.fresh.shares && `${f.offer.fresh.shares} shares`, amount(f.offer.fresh.amount)].filter(Boolean).join(", ") || "—"],
        ["Offer for sale", [f.offer.offer_for_sale.shares && `${f.offer.offer_for_sale.shares} shares`, amount(f.offer.offer_for_sale.amount)].filter(Boolean).join(", ") || "—"],
        ["Total offer", [f.offer.total.shares && `${f.offer.total.shares} shares`, amount(f.offer.total.amount)].filter(Boolean).join(", ") || "—"],
        ["Promoter holding", f.promoter_holding.pre_offer_pct || f.promoter_holding.post_offer_pct ? `${shown(f.promoter_holding.pre_offer_pct)}% before, ${shown(f.promoter_holding.post_offer_pct)}% after` : "—"],
        ["Promoters", f.promoters.length ? f.promoters.join(", ") : "—"],
        ["Lead managers", f.lead_managers.length ? f.lead_managers.join(", ") : "—"],
        ["Registrar", f.registrar?.name ?? "—"],
    ]
    return (
        <>
            <PageHeader title={f.company} description={`${f.filed}${f.listed ? ` · listed on NSE as ${f.listed.symbol} on ${day(f.listed.listing_date)}` : ""}`}
                actions={<a href={f.document_url} target="_blank" rel="noreferrer" className="text-sm font-medium text-primary hover:underline">Prospectus on SEBI</a>} />

            <Panel id="ipo-timeline" title="Timeline" description="The dates the prospectus plans. The exchanges confirm them as the issue runs.">
                {f.timeline.length === 0 ? <PanelMessage>The prospectus doesn't print its dates.</PanelMessage> : (
                    <ol className="grid gap-3 p-4 pt-3 sm:grid-cols-3 lg:grid-cols-6">
                        {f.timeline.map(t => (
                            <li key={t.key}><p className="text-xs text-muted-foreground">{t.label}</p><p className="text-sm font-semibold text-foreground">{day(t.date)}</p><p className="text-[11px] text-muted-foreground">{page(t.page)}</p></li>
                        ))}
                    </ol>
                )}
            </Panel>

            <Panel id="ipo-offer" title="The offer" description="The price band and lot size aren't in the prospectus; they come in a notice a few days before bidding.">
                <dl className="grid grid-cols-1 gap-3 p-4 pt-3 sm:grid-cols-3">
                    {facts.map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm font-semibold text-foreground">{value}</dd></div>)}
                </dl>
                {f.reservation.length > 0 && (
                    <div className="px-4 pb-4">
                        <Table label="Who the shares are reserved for">
                            <THead><tr><Th>Investor category</Th><Th>Share of the offer</Th></tr></THead>
                            <TBody>{f.reservation.map(r => <Tr key={r.category}><Td className="text-foreground">{r.category}</Td><Td>{r.share}</Td></Tr>)}</TBody>
                        </Table>
                    </div>
                )}
            </Panel>

            <Panel id="ipo-lots" title="Lot calculator" description="Lots and money for each investor category.">
                <LotCalculator sme={f.sme} priceText={price} onPriceText={setTyped} />
            </Panel>

            <Valuation f={f} price={Number(price)} />

            {(f.flags?.length ?? 0) > 0 && (
                <Panel id="ipo-flags" title="Worth weighing" description="Plain facts from the checked figures. Research, not advice.">
                    <ul className="space-y-1.5 p-4 pt-3 text-sm">
                        {f.flags!.map(x => (
                            <li key={x.text} className="flex items-start gap-2">
                                {x.tone === "warn" ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-q-risk-high" aria-label="Caution" />
                                    : <ThumbsUp className="mt-0.5 size-4 shrink-0 text-q-risk-low" aria-label="In its favour" />}
                                <span>{x.text} {x.page && <span className="text-xs text-muted-foreground">{page(x.page)}</span>}</span>
                            </li>
                        ))}
                    </ul>
                </Panel>
            )}

            {f.objects.length > 0 && (
                <Panel id="ipo-objects" title="What the money is for" description="From the fresh issue.">
                    <ul className="divide-y divide-border">
                        {f.objects.map(o => <li key={o.purpose} className="flex justify-between gap-4 px-4 py-2 text-sm"><span>{o.purpose}</span><span className="tabular-nums text-muted-foreground">{amount(o.amount) ?? "—"}</span></li>)}
                    </ul>
                </Panel>
            )}

            <Grid title="Financials" id="ipo-financials" note={`As restated in the prospectus${unit}.`} periods={f.financials.periods} rows={f.financials.rows} rupees />
            <Grid title="Key ratios" id="ipo-kpis" note="As the prospectus reports them." periods={f.financials.periods} rows={f.kpis} />
            <Grid title="Growth and margins" id="ipo-derived" note="Worked out here from the financials above. Growth compares full years only." periods={f.financials.periods} rows={f.derived ?? []} />

            {f.peers.length > 0 && (
                <Panel id="ipo-peers" title="Listed peers" description="The company's own comparison, from Basis for the offer price.">
                    <Table label="Listed peers">
                        <THead><tr><Th sticky>Company</Th><Th numeric>EPS (₹)</Th><Th numeric>P/E</Th><Th numeric>RoNW %</Th><Th numeric>NAV a share (₹)</Th></tr></THead>
                        <TBody>{f.peers.map(p => <Tr key={p.name}><Td sticky className="text-foreground">{p.name}</Td><Td numeric>{p.eps ? `₹${p.eps}` : "—"}</Td><Td numeric>{shown(p.pe)}</Td><Td numeric>{shown(p.ronw)}</Td><Td numeric>{p.nav ? `₹${p.nav}` : "—"}</Td></Tr>)}</TBody>
                    </Table>
                </Panel>
            )}

            <Panel id="ipo-allotment" title="Allotment status" description="After allotment is decided, check with the registrar or the exchange you applied through.">
                <ul className="flex flex-wrap gap-x-6 gap-y-2 p-4 pt-3 text-sm">
                    {f.registrar && <li><a href={f.registrar.allotment_url} target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">{f.registrar.name} (registrar)</a></li>}
                    <li><a href="https://www.bseindia.com/investors/appli_check.aspx" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">BSE</a></li>
                    <li><a href="https://www.nseindia.com/invest/check-trades-bids-verify-ipo-bids" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">NSE</a></li>
                </ul>
            </Panel>

            <Panel id="ipo-checks" title="How this was checked" description="Dates, face value, exchanges and registrar are read from the prospectus's fixed wording. Figures from its tables are kept only if they're printed in the prospectus.">
                <ul className="space-y-1.5 p-4 pt-3 text-sm">
                    {f.checks.map(c => (
                        <li key={c.name} className="flex items-start gap-2">
                            {c.ok === true ? <Check className="mt-0.5 size-4 shrink-0 text-q-risk-low" aria-label="Passed" />
                                : c.ok === false ? <X className="mt-0.5 size-4 shrink-0 text-q-risk-high" aria-label="Failed" />
                                    : <CircleHelp className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Not enough data to check" />}
                            <span>{c.name}</span>
                        </li>
                    ))}
                </ul>
            </Panel>
        </>
    )
}

/** P/E at the upper price on the latest full year's EPS, against the peers the prospectus names. */
function Valuation({ f, price }: { f: Filing; price: number }) {
    const eps = f.eps?.basic
    const v = valuation(price, eps, f.peers)
    const n = (x: number) => x.toFixed(1)
    return (
        <Panel id="ipo-valuation" title="Valuation" description="On the latest full year's earnings, before the new shares. Fresh shares spread the profit thinner, so the P/E after the issue is higher.">
            <div className="p-4 pt-3 text-sm">
                {!eps ? <p className="text-muted-foreground">The prospectus's basic EPS wasn't found, so there's no P/E to work out.</p>
                    : v.loss ? <p>The company made a loss in {f.eps?.period ?? "its latest year"} (basic EPS ₹{eps}), so a P/E doesn't apply.</p>
                        : v.pe === null ? <p className="text-muted-foreground">Enter the upper price in the lot calculator to see the P/E.</p> : (
                            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div><dt className="text-xs text-muted-foreground">P/E at ₹{price}</dt><dd className="font-semibold text-foreground">{n(v.pe)}</dd>
                                    <dd className="text-[11px] text-muted-foreground">Basic EPS ₹{eps}, {f.eps?.period}{f.sources.eps ? `, ${page(f.sources.eps)}` : ""}</dd></div>
                                <div><dt className="text-xs text-muted-foreground">Listed peers' median P/E</dt><dd className="font-semibold text-foreground">{v.median === null ? "—" : n(v.median)}</dd>
                                    <dd className="text-[11px] text-muted-foreground">{v.peers ? `${v.peers} peer${v.peers === 1 ? "" : "s"} the prospectus names` : "No peer P/E in the prospectus"}</dd></div>
                                <div><dt className="text-xs text-muted-foreground">Versus peers</dt><dd className="font-semibold text-foreground">
                                    {v.premium === null ? "—" : Math.abs(v.premium) < 0.005 ? "In line" : `${Math.round(Math.abs(v.premium) * 100)}% ${v.premium > 0 ? "above" : "below"}`}</dd></div>
                            </dl>
                        )}
            </div>
        </Panel>
    )
}

function Grid({ title, id, note, periods, rows, rupees }: { title: string; id: string; note: string; periods: string[]; rows: { name: string; values: (string | null)[] }[]; rupees?: boolean }) {
    if (!rows.length || !periods.length) return null
    return (
        <Panel id={id} title={title} description={note}>
            <Table label={title}>
                <THead><tr><Th sticky>{" "}</Th>{periods.map(p => <Th key={p} numeric>{p}</Th>)}</tr></THead>
                <TBody>{rows.map(r => <Tr key={r.name}><Td sticky rowHeader className="text-foreground">{r.name}</Td>{periods.map((p, i) => <Td key={p} numeric>{rupees ? r.values[i] ? inScale(r.values[i], null) : "—" : shown(r.values[i])}</Td>)}</Tr>)}</TBody>
            </Table>
        </Panel>
    )
}
