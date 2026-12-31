import { withRupee } from "@/lib/format"

// SEBI's main-board bands by application size: retail up to ₹2 lakh, small HNI above that up to ₹10 lakh, big HNI above
const RETAIL_MAX = 200_000
const SMALL_HNI_MAX = 1_000_000

/** Lots and money for each investor category, from the upper price and the lot size. SME issues follow SEBI's 2025
 * SME rules: individual investors apply for exactly two lots; HNIs for three lots or more. */
export function lotBands(price: number, lot: number, sme = false) {
    const perLot = price * lot
    if (sme) {
        const sHniMax = Math.floor(SMALL_HNI_MAX / perLot)
        return [
            { category: "Individual investors", min: 2, max: 2 },
            { category: "Small HNI (up to ₹10 lakh)", min: 3, max: sHniMax },
            { category: "Big HNI (above ₹10 lakh)", min: Math.max(3, sHniMax + 1), max: null },
        ].filter(b => b.max === null || b.max >= b.min).map(b => ({ ...b, perLot }))
    }
    const retailMax = Math.max(1, Math.floor(RETAIL_MAX / perLot))
    const sHniMax = Math.floor(SMALL_HNI_MAX / perLot)
    return [
        { category: "Retail (up to ₹2 lakh)", min: 1, max: retailMax },
        { category: "Small HNI (₹2 to ₹10 lakh)", min: retailMax + 1, max: sHniMax },
        { category: "Big HNI (above ₹10 lakh)", min: sHniMax + 1, max: null },
    ].filter(b => b.max === null || b.max >= b.min).map(b => ({ ...b, perLot }))
}

/** "₹ 100 - 105" -> 105: the upper end of a price band. */
export const upperPrice = (band: string | null | undefined) => Math.max(0, ...(band ?? "").replace(/,/g, "").match(/\d+(?:\.\d+)?/g)?.map(Number) ?? []) || null

/** A figure as a prospectus prints it: "1,234.50" -> 1234.5, "(3.09)" -> -3.09. */
const printed = (v: string) => Number(v.replace(/,/g, "").replace(/^\((.*)\)$/, "-$1"))

/** P/E at `price` on the prospectus's basic EPS, against the median P/E of the listed peers it names. */
export function valuation(price: number, eps: string | null | undefined, peers: { pe: string | null }[]) {
    const e = eps ? printed(eps) : NaN
    const pes = peers.map(p => (p.pe ? printed(p.pe) : NaN)).filter(v => v > 0).sort((a, b) => a - b)
    const n = pes.length
    const median = n ? (n % 2 ? pes[(n - 1) / 2] : (pes[n / 2 - 1] + pes[n / 2]) / 2) : null
    const pe = price > 0 && e > 0 ? price / e : null
    return { pe, loss: e <= 0, median, peers: n, premium: pe && median ? pe / median - 1 : null }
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
