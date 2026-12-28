import { withRupee } from "@/lib/format"

// SEBI's main-board bands by application size: retail up to ₹2 lakh, small HNI above that up to ₹10 lakh, big HNI above
const RETAIL_MAX = 200_000
const SMALL_HNI_MAX = 1_000_000

/** Lots and money for each investor category on a main-board IPO, from the upper price and the lot size. */
export function lotBands(price: number, lot: number) {
    const perLot = price * lot
    const retailMax = Math.max(1, Math.floor(RETAIL_MAX / perLot))
    const sHniMax = Math.floor(SMALL_HNI_MAX / perLot)
    return [
        { category: "Retail (up to ₹2 lakh)", min: 1, max: retailMax },
        { category: "Small HNI (₹2 to ₹10 lakh)", min: retailMax + 1, max: sHniMax },
        { category: "Big HNI (above ₹10 lakh)", min: sHniMax + 1, max: null },
    ].filter(b => b.max === null || b.max >= b.min).map(b => ({ ...b, perLot }))
}

/** NSE writes prices as "Rs.78 to Rs.82" or "Rs 1,200": show them with ₹. */
export const rupees = (text: string | null | undefined) => withRupee(text) || "—"

/** "₹ in lakhs" / "Rs. in million" -> "lakh" / "million": the scale a prospectus prints its amounts in. */
export const scaleOf = (unit: string | null | undefined) => unit?.match(/lakh|million|crore|billion/i)?.[0].toLowerCase() ?? null

/** A prospectus amount as printed, in rupees: "4,500.00" -> "₹4,500.00 lakh". */
export const inScale = (amount: string | null | undefined, unit: string | null | undefined) => {
    if (!amount) return null
    const scale = scaleOf(unit)
    return `${amount.startsWith("(") || amount.startsWith("-") ? "-" : ""}₹${amount.replace(/^[(-]|\)$/g, "")}${scale ? ` ${scale}` : ""}`
}
