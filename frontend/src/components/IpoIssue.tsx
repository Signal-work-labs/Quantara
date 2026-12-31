import { useQuery } from "@tanstack/react-query"
import { Check, Circle, ExternalLink } from "lucide-react"
import apiClient from "@/lib/api"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import LotCalculator from "@/components/LotCalculator"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { day } from "@/lib/format"
import { cn } from "@/lib/utils"
import { rupees, upperPrice } from "@/lib/ipo"
import { inr } from "@/lib/investment-calculators"
import type { Ipo, IssueFacts } from "@/hooks/useMarketEvents"

interface Company { cin: string | null; address: string | null; email: string | null; phone: string | null; website: string | null; promoters: string | null; about: string | null }

const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })

function Facts({ items }: { items: [string, React.ReactNode][] }) {
    return (
        <dl className="grid grid-cols-2 gap-3 p-4 pt-3 sm:grid-cols-3">
            {items.map(([label, value]) => (
                <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm font-semibold text-foreground">{value || "—"}</dd></div>
            ))}
        </dl>
    )
}

/** Opens, closes, then SEBI's T+3 steps; each marked done, today or still to come by the date in India. */
export function TimelinePanel({ ipo, facts }: { ipo: Ipo; facts: IssueFacts | undefined }) {
    const today = todayIst()
    const steps = [
        { key: "opens", label: "Opens", date: facts?.start_date ?? ipo.start_date, expected: false },
        { key: "closes", label: "Closes", date: facts?.end_date ?? ipo.end_date, expected: false },
        ...(facts?.timeline ?? []).map(s => s.key === "listing" && ipo.listing_date
            ? { ...s, date: ipo.listing_date, expected: false } : { ...s, expected: true }),
    ].filter((s): s is { key: string; label: string; date: string; expected: boolean } => !!s.date)
    if (!steps.length) return null
    return (
        <Panel id="ipo-timeline" title="Timeline" description="Expected dates follow SEBI's schedule of listing three working days after closing; the registrar's notice is final.">
            <ol className="space-y-2 p-4 pt-3">
                {steps.map(s => {
                    const state = s.date < today ? "done" : s.date === today ? "today" : "next"
                    return (
                        <li key={s.key} className="flex items-center gap-3 text-sm">
                            {state === "done" ? <Check className="size-4 shrink-0 text-q-risk-low" aria-hidden="true" />
                                : <Circle className={cn("size-4 shrink-0", state === "today" ? "fill-primary text-primary" : "text-muted-foreground")} aria-hidden="true" />}
                            <span className={cn("w-32 font-medium", state === "next" ? "text-muted-foreground" : "text-foreground")}>{s.label}</span>
                            <span className="text-foreground">{day(s.date)}</span>
                            <span className="text-xs text-muted-foreground">{state === "done" ? "Done" : state === "today" ? "Today" : s.expected ? "Expected" : ""}</span>
                        </li>
                    )
                })}
            </ol>
        </Panel>
    )
}

const SUBSCRIPTION: [string, string, boolean?][] = [
    ["qib", "Institutions (QIB)"], ["nii", "HNIs (NII)"], ["nii_big", "Big HNIs (above ₹10 lakh)", true], ["nii_small", "Small HNIs (₹2 to ₹10 lakh)", true],
    ["retail", "Retail"], ["employee", "Employees"], ["total", "Total"],
]

export function SubscriptionPanel({ facts }: { facts: IssueFacts }) {
    const sub = facts.subscription ?? {}  // a partial payload must not crash the page
    const rows = SUBSCRIPTION.filter(([k]) => sub[k] !== undefined)
    return (
        <Panel id="ipo-subscription" title="Subscription" description="Times each category's quota was bid for, from NSE. Updated through the bidding days.">
            {rows.length === 0 ? <PanelMessage>NSE hasn't published bids for this issue yet.</PanelMessage> : (
                <Table label="Subscription by category">
                    <THead><tr><Th>Category</Th><Th numeric>Subscribed</Th></tr></THead>
                    <TBody>{rows.map(([k, label, indent]) => (
                        <Tr key={k}>
                            <Td className={cn(indent ? "pl-8 text-muted-foreground" : "text-foreground", k === "total" && "font-semibold")}>{label}</Td>
                            <Td numeric className={cn(k === "total" && "font-semibold")}>{+sub[k].toFixed(2)}x</Td>
                        </Tr>
                    ))}</TBody>
                </Table>
            )}
        </Panel>
    )
}

export function IssuePanel({ ipo, facts, actions }: { ipo: Ipo; facts: IssueFacts | undefined; actions?: React.ReactNode }) {
    const price = upperPrice(facts?.price_range ?? ipo.price)
    const lot = facts?.lot_shares
    const size = facts && (facts.fresh_issue_crore !== null || facts.offer_for_sale_crore !== null)
        ? [facts.fresh_issue_crore && `₹${facts.fresh_issue_crore.toLocaleString("en-IN")} Cr new shares`, facts.offer_for_sale_crore && `₹${facts.offer_for_sale_crore.toLocaleString("en-IN")} Cr sold by holders`].filter(Boolean).join(" + ")
        : null
    return (
        <Panel id="ipo-facts" title="The issue" action={actions}>
            <Facts items={[
                ["Status", `${ipo.status}${ipo.subscribed_times !== null ? `, subscribed ${+ipo.subscribed_times.toFixed(2)}x` : ""}`],
                ["Price", rupees(facts?.price_range ?? ipo.price)],
                ["Lot", lot ? `${lot.toLocaleString("en-IN")} shares${price ? ` (${inr(lot * price)})` : ""}` : null],
                ["Issue size", size],
                ["Face value", facts?.face_value?.replace(/^Rs\.?\s*/, "₹") ?? null],
                ["Segment", ipo.segment],
            ]} />
        </Panel>
    )
}

export function LotsPanel({ facts, sme }: { facts: IssueFacts | undefined; sme: boolean }) {
    const price = upperPrice(facts?.price_range)
    return (
        <Panel id="ipo-lots" title="Lot calculator" description="How many lots each kind of investor can apply for, and what that costs at the top of the price band.">
            {/* keyed so the calculator starts from NSE's numbers once they arrive */}
            <LotCalculator key={`${facts?.lot_shares}-${price}`} price={price} lot={facts?.lot_shares} sme={sme} />
        </Panel>
    )
}

export function AnchorPanel({ url }: { url: string }) {
    return (
        <Panel id="ipo-anchors" title="Anchor investors" description="Large institutions given shares the working day before the issue opened, at the issue price.">
            <p className="p-4 pt-3 text-sm text-muted-foreground">
                NSE publishes who they are and how much each took as the company's letter to the exchange.{" "}
                <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                    Anchor allocation report (NSE)<ExternalLink className="size-3.5" aria-hidden="true" /></a>
            </p>
        </Panel>
    )
}

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\bAnd\b/g, "and")
// Only a plain web address from the prospectus becomes a link
const site = (w: string | null) => w && /^(https?:\/\/)?[\w-]+(\.[\w-]+)+\/?$/i.test(w) ? (w.startsWith("http") ? w : `https://${w}`) : null

/** The company, from the prospectus cover page and business overview (read once, cached a week), plus NSE's contacts. */
export function CompanyPanel({ symbol, series, facts }: { symbol: string; series: "EQ" | "SME"; facts: IssueFacts | undefined }) {
    const { data, isLoading, isError } = useQuery({
        queryKey: ["ipoCompany", symbol, series], retry: false, staleTime: 24 * 3600 * 1000,
        queryFn: async () => (await apiClient.get<Company>(`/market/ipos/${encodeURIComponent(symbol)}/company`, { params: { series } })).data,
    })
    const href = site(data?.website ?? null)
    return (
        <Panel id="ipo-company" title="About the company" description="From the company's prospectus and NSE's issue data.">
            {isLoading ? <div className="p-4 pt-3"><p role="status" className="mb-2 text-sm text-muted-foreground">Reading the prospectus…</p><PanelSkeleton rows={3} /></div> : (
                <>
                    {data?.about && <p className="px-4 pt-3 text-sm text-foreground">{data.about}</p>}
                    {isError && <p className="px-4 pt-3 text-sm text-muted-foreground">The prospectus couldn't be read, so only NSE's contacts are shown.</p>}
                    <Facts items={[
                        ["Registered office", data?.address],
                        ["Phone", data?.phone],
                        ["Email", data?.email && <a href={`mailto:${data.email}`} className="text-primary hover:underline">{data.email}</a>],
                        ["Website", href && <a href={href} target="_blank" rel="noreferrer noopener" className="text-primary hover:underline">{data!.website!.replace(/^https?:\/\//, "")}</a>],
                        ["Promoters", data?.promoters && titleCase(data.promoters)],
                        ["CIN", data?.cin],
                        ["Lead managers", facts?.lead_managers],
                        ["Registrar", facts?.registrar && <>{facts.registrar}{facts.registrar_contact && <span className="block text-xs font-normal text-muted-foreground">{facts.registrar_contact}</span>}</>],
                    ]} />
                </>
            )}
        </Panel>
    )
}
