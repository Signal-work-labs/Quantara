import { useState } from "react"
import { Field, InputGroup } from "@/components/ui/field"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { inr } from "@/lib/investment-calculators"
import { lotBands } from "@/lib/ipo"

/** `priceText` / `onPriceText` let a page share the upper price with other panels; otherwise the calculator keeps its own. */
export default function LotCalculator({ price: initialPrice, lot: initialLot, sme, priceText, onPriceText }: {
    price?: number | null; lot?: number | null; sme?: boolean; priceText?: string; onPriceText?: (v: string) => void
}) {
    const [own, setOwn] = useState(initialPrice ? String(initialPrice) : "")
    const price = priceText ?? own, setPrice = onPriceText ?? setOwn
    const [lot, setLot] = useState(initialLot ? String(initialLot) : "")
    const p = Number(price), l = Math.round(Number(lot))
    const bands = p > 0 && l > 0 ? lotBands(p, l, sme) : []
    return (
        <div className="space-y-3 p-4 pt-3">
            <div className="flex flex-wrap gap-3">
                <Field label="Upper price" className="w-40"><InputGroup id="lot-price" prefix="₹" type="number" inputMode="decimal" min={0} value={price} onChange={e => setPrice(e.target.value)} /></Field>
                <Field label="Shares per lot" className="w-40"><InputGroup id="lot-size" type="number" inputMode="numeric" min={1} value={lot} onChange={e => setLot(e.target.value)} /></Field>
            </div>
            {bands.length === 0 ? <p className="text-xs text-muted-foreground">Enter the price band's upper price and the lot size, from the issue's price band notice.</p> : (
                <Table label="Lots by investor category">
                    <THead><tr><Th>Category</Th><Th numeric>Lots</Th><Th numeric>Shares</Th><Th numeric>Amount</Th></tr></THead>
                    <TBody>{bands.map(b => (
                        <Tr key={b.category}>
                            <Td className="text-foreground">{b.category}</Td>
                            <Td numeric>{b.max === null ? `${b.min} or more` : b.min === b.max ? b.min : `${b.min} to ${b.max}`}</Td>
                            <Td numeric>{b.max === null ? `${(b.min * l).toLocaleString("en-IN")}+` : `${(b.min * l).toLocaleString("en-IN")}${b.max !== b.min ? ` to ${(b.max * l).toLocaleString("en-IN")}` : ""}`}</Td>
                            <Td numeric>{b.max === null ? `${inr(b.min * b.perLot)}+` : `${inr(b.min * b.perLot)}${b.max !== b.min ? ` to ${inr(b.max * b.perLot)}` : ""}`}</Td>
                        </Tr>
                    ))}</TBody>
                </Table>
            )}
            {sme && bands.length > 0 && <p className="text-xs text-muted-foreground">SME rules: individuals apply for exactly two lots. The issue's prospectus is final.</p>}
        </div>
    )
}
