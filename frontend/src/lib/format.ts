/** Number formats shared by every page, so the same figure never reads two ways. */

/** An index level: always two decimals, Indian digit grouping ("25,800.60", "83,919.71"). */
export const indexLevel = (v: number | null | undefined) =>
    v === null || v === undefined ? "—" : v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** "+1.12%" from 1.12 or from the API's "+1.12%" string; null when unknown. */
export const changePct = (v: number | string | null | undefined): number | null => {
    if (v === null || v === undefined || v === "") return null
    const n = typeof v === "number" ? v : Number(String(v).replace(/[%+\s]/g, ""))
    return Number.isFinite(n) ? n : null
}

/** "20 Nov" from "2026-11-20", read as a calendar day (no time-zone shift). */
export const shortDay = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number)
    return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
}

/** "26 Dec 2026" from "2026-12-26" or a full timestamp, read as a calendar day (no time-zone shift). */
export const fullDay = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number)
    return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
}

/** Today's date in India as "YYYY-MM-DD", the form NAV dates come in. */
export const todayInIndia = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })

/** "NAV of 20 Nov" when a fund's price isn't today's (AMFI publishes once a day, after close); else null. */
export const staleNav = (priceDate: string | null | undefined) =>
    priceDate && priceDate !== todayInIndia() ? `NAV of ${shortDay(priceDate)}` : null

/** A fund's name without its plan and option: "X Fund - Direct Plan - Growth" → "X Fund". */
export const fundName = (name: string) => name.replace(/\s*-\s*(direct|regular|growth|idcw)\b.*$/i, "")

/** What to buy for each asset class when you hold nothing in it. */
export const WHERE = { equity: "stocks or an equity fund", debt: "a debt fund or bond ETF", cash: "a liquid fund or liquid ETF", gold: "a gold ETF or gold fund" }

/** "12 Jan 2027" for an ISO date (YYYY-MM-DD), or "—". */
export const day = (iso: string | null | undefined) =>
    iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"

/** Text from NSE or a call summary says "Rs 410 Cr" / "Rs.5": show it with ₹. */
export const withRupee = <T extends string | null | undefined>(text: T): T =>
    (text ? text.replace(/\bRs\.?\s*(?=[\d(-])/gi, "₹").replace(/\bINR\s*(?=\d)/g, "₹") : text) as T
