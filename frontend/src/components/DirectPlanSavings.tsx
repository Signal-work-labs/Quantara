import Panel, { PanelSkeleton } from "@/components/Panel"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useDirectSavings } from "@/hooks/usePortfolios"
import { fundName } from "@/lib/format"
import { money, tone } from "@/lib/money"

/** On the Portfolios page, only when you hold Regular-plan funds: what each costs a year against its Direct twin. */
export default function DirectPlanSavings() {
    const { data, isLoading } = useDirectSavings()
    const switches = Array.isArray(data?.switches) ? data.switches : [], unchecked = Array.isArray(data?.unchecked) ? data.unchecked : []
    if (isLoading) return <Panel id="direct-plans" info="Regular plans pay a distributor commission out of the fund each year; Direct plans of the same fund don't, so they return more." title="Regular plans vs Direct"><PanelSkeleton rows={3} /></Panel>
    if (!switches.length && !unchecked.length) return null
    return (
        <Panel id="direct-plans" info="The gap is the Direct plan's return minus yours, over 3 years (else 1). Regular plans pay a distributor commission out of the fund each year; Direct plans of the same fund don't, so they return more." title="Regular plans vs Direct"
            description="What the Direct plan of each fund would have earned you.">
            <div className="p-4 space-y-4">
                {switches.length > 0 && <p className="text-sm">
                    Holding these in Regular plans costs about <strong>{money(data?.cost_per_year ?? 0, "INR")}</strong> a year at today's value.
                </p>}
                {switches.length > 0 && (
                    <Table className="-mx-4 w-[calc(100%+2rem)]">
                        <THead><tr><Th>Fund</Th><Th numeric>Cost a year</Th><Th numeric className="hidden sm:table-cell">Value</Th><Th numeric>Gain if switched</Th></tr></THead>
                        <TBody>
                            {switches.map(s => (
                                <Tr key={s.code}>
                                    <Td rowHeader>
                                        {fundName(s.name)}
                                        <span className="block text-xs text-muted-foreground">
                                            {s.years === 1 ? "1 year" : `${s.years} years`}: {s.regular_return.toFixed(1)}% a year Regular vs {s.direct_return.toFixed(1)}% Direct
                                            {s.held_in.length > 0 && ` · in ${s.held_in.join(", ")}`}
                                        </span>
                                    </Td>
                                    <Td numeric>{money(s.cost_per_year, "INR")}</Td>
                                    <Td numeric className="hidden sm:table-cell">{money(s.value, "INR")}</Td>
                                    <Td numeric className={tone(s.gain)}>{money(s.gain, "INR", true)}</Td>
                                </Tr>
                            ))}
                        </TBody>
                    </Table>
                )}
                <div className="text-xs text-muted-foreground space-y-1">
                    {switches.length > 0 && <p>Switching is a sale: the gain is taxed, and units under a year old may carry an exit load. One way to avoid both is to stop new SIPs into the Regular plan and start them in the Direct one.</p>}
                    {unchecked.length > 0 && <p>No Direct plan to compare yet: {unchecked.map(n => fundName(n)).join(", ")}.</p>}
                </div>
            </div>
        </Panel>
    )
}
