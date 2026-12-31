/** The fund explorer's peer groups (AMFI categories, cleaned up by peer_group() in backend/app/services/fund_returns.py)
 *  as plain fund types, each under the holding period it suits. Groups not listed here go under "Other". */

export type Horizon = "1" | "3" | "5" | "5+" | "other"

export const HORIZONS: { value: Horizon; label: string; about: string }[] = [
    { value: "1", label: "Under 1 year", about: "No shares: safe and easy to withdraw." },
    { value: "3", label: "1–3 years", about: "Little or no shares: a market fall wouldn't have time to recover." },
    { value: "5", label: "3–5 years", about: "Mostly debt, with some shares or a mix that shifts between them." },
    { value: "5+", label: "Over 5 years", about: "Mostly shares: they swing more, but have the longest to recover." },
    { value: "other", label: "Other", about: "Funds of funds, ETFs, gold and silver, fixed-term plans and the rest." },
]

interface FundType { id: string; label: string; about?: string; horizons: Horizon[]; groups: string[] }

const t = (horizon: Horizon | Horizon[], label: string, about: string, ...groups: string[]): FundType =>
    ({ id: groups[0], label, about, horizons: ([] as Horizon[]).concat(horizon), groups })

const TYPES: FundType[] = [
    t("1", "Overnight", "Lends for one day at a time; the lowest risk of any fund.", "overnight"),
    t("1", "Liquid", "Very short loans (up to 91 days), for money you may need any day.", "liquid"),
    t(["1", "3"], "Money market", "Loans of up to a year to banks and companies.", "money market"),
    t("1", "Ultra-short duration", "Loans of about 3 to 6 months.", "ultra short duration", "ultra short term", "ultra short to short term"),
    t("3", "Arbitrage", "Earns from small price gaps between the share and futures markets; taxed like shares.", "arbitrage"),
    t("3", "Short duration", "Loans of 1 to 3 years.", "short duration", "short term"),
    t("3", "Banking & PSU debt", "Lends mostly to banks and government-owned companies.", "banking and psu debt", "banking and psu"),
    t("3", "Floating rate", "Loans whose interest resets with market rates.", "floating interest rates"),
    t("5", "Corporate bond", "Lends mostly to top-rated companies.", "corporate bond"),
    t("5", "Medium duration", "Loans of 3 to 4 years.", "medium duration", "medium term", "medium to long term", "long term"),
    t("5", "Government bonds (gilt)", "Lends only to the government: no default risk, but prices move with interest rates.", "gilt", "10-year constant maturity gilt"),
    t("5", "Dynamic bond", "Changes how long it lends for as interest rates move.", "dynamic bond", "dynamic term"),
    t("5", "Credit risk", "Lends to lower-rated companies for more interest; a higher chance of default.", "credit risk"),
    t("5", "Conservative hybrid", "Mostly debt, with up to a quarter in shares.", "conservative hybrid"),
    t("5", "Equity savings", "Shares, arbitrage and debt in roughly equal parts.", "equity savings"),
    t("5", "Balanced advantage", "Moves between shares and debt as markets change.", "dynamic asset allocation or balanced advantage", "balanced advantage fund/ dynamic asset allocation"),
    t("5", "Multi-asset", "Shares, debt and gold together.", "multi asset allocation"),
    t("5+", "Index funds", "Copy an index such as the Nifty 50, at low cost.", "index"),
    t("5+", "Large cap", "The 100 biggest companies.", "large cap"),
    t("5+", "Flexi cap", "Companies of any size, as the manager chooses.", "flexi cap"),
    t("5+", "Large & mid cap", "At least a third each in large and mid-sized companies.", "large & mid cap"),
    t("5+", "Multi cap", "At least a quarter each in large, mid and small companies.", "multi cap"),
    t("5+", "Mid cap", "Companies ranked 101 to 250 by size.", "mid cap"),
    t("5+", "Small cap", "Smaller companies: the biggest swings.", "small cap"),
    t("5+", "Tax saving (ELSS)", "Shares with a 3-year lock-in; saves tax under the old regime.", "elss", "elss- tax saver"),
    t("5+", "Aggressive hybrid", "65–80% in shares, the rest in debt.", "aggressive hybrid", "balanced hybrid"),
    t("5+", "Focused", "No more than 30 companies.", "focused"),
    t("5+", "Value & contra", "Companies the manager thinks are cheap or out of favour.", "value", "contra"),
    t("5+", "Dividend yield", "Companies that pay high dividends.", "dividend yield"),
    t("5+", "Sector or theme", "One sector or theme, such as banks or technology: higher risk.", "sectoral/ thematic", "sectoral", "thematic"),
    t("5+", "Retirement", "Solution-oriented: locked in until 5 years or retirement.", "retirement"),
    t("5+", "Children's", "Solution-oriented: locked in for 5 years or until the child is 18.", "children’s", "childrens'"),
    t("5+", "Other equity", "Share funds AMFI lists under a general category.", "equity"),
]
const BY_GROUP = new Map(TYPES.flatMap(type => type.groups.map(g => [g, type] as const)))

const title = (g: string) => (g || "Uncategorised").replace(/\b\w/g, c => c.toUpperCase())

/** "Example Mid Cap Fund - Direct Plan - Growth" → "Example Mid Cap Fund" */
export const shortName = (n: string) => n.replace(/\s*-\s*(direct|regular)\s+plan.*$/i, "").replace(/\s*-\s*growth.*$/i, "")

export function fundType(group: string): FundType {
    return BY_GROUP.get(group) ?? (group.endsWith(" index") ? BY_GROUP.get("index")! : { id: group, label: title(group), horizons: ["other"], groups: [group] })
}

/** The types present in the explorer's groups, with fund counts and the exact groups each covers, in TYPES order. */
export function fundTypes(groups: { group: string; count: number }[]) {
    const out = new Map<string, FundType & { count: number }>()
    for (const { group, count } of groups) {
        const type = fundType(group)
        const seen = out.get(type.id) ?? { ...type, groups: [], count: 0 }
        seen.groups.push(group); seen.count += count
        out.set(type.id, seen)
    }
    const order = (id: string) => { const i = TYPES.findIndex(type => type.id === id); return i < 0 ? TYPES.length : i }
    return [...out.values()].sort((a, b) => order(a.id) - order(b.id) || b.count - a.count)
}
