/** Where to keep money for a goal: by what it's for and how far away it is. Fund groups are the fund explorer's
 *  peer groups; keep them in step with GOAL_GROUPS in backend/app/services/fund_returns.py. */

export const GOAL_KINDS = [
    { value: "emergency", label: "Emergency fund", example: "Six months of expenses" },
    { value: "house", label: "House", example: "House down payment" },
    { value: "education", label: "Education", example: "Master's degree" },
    { value: "child", label: "Child's future", example: "Daughter's college" },
    { value: "car", label: "Car or bike", example: "New car" },
    { value: "wedding", label: "Wedding", example: "Wedding" },
    { value: "travel", label: "Travel", example: "Europe trip" },
    { value: "business", label: "Business", example: "Start a café" },
    { value: "other", label: "Something else", example: "New laptop" },
] as const
export type GoalKind = (typeof GOAL_KINDS)[number]["value"]

export interface GoalIdea {
    /** One line on how much risk suits the time left. */
    mix: string
    /** Fund explorer peer groups, best first. */
    groups: string[]
    /** Places other than mutual funds. */
    sources: string[]
}

const BY_YEARS: { upTo: number; idea: GoalIdea }[] = [
    { upTo: 1, idea: { mix: "No shares: keep it safe and easy to withdraw.", groups: ["liquid", "money market"],
        sources: ["Savings account or sweep-in FD", "Bank fixed deposit"] } },
    { upTo: 3, idea: { mix: "Little or no shares: a market fall now wouldn't have time to recover.", groups: ["money market", "arbitrage", "banking and psu debt"],
        sources: ["Recurring deposit (RD) for a fixed monthly amount", "Bank or Post Office fixed deposit"] } },
    { upTo: 5, idea: { mix: "About a third in shares (an index fund), the rest in debt.", groups: ["corporate bond", "nifty 50 index"],
        sources: ["National Savings Certificate (5-year lock-in)", "Bank fixed deposit for the debt part"] } },
    { upTo: Infinity, idea: { mix: "Mostly shares, moving to debt in the last 3 years.", groups: ["nifty 50 index", "flexi cap"],
        sources: ["PPF, if you can lock money away for 15 years (tax-free)"] } },
]

const EXTRA: Partial<Record<GoalKind, string[]>> = {
    child: ["Sukanya Samriddhi Yojana, for a daughter under 10"],
    education: ["Sukanya Samriddhi Yojana, if it's for a daughter under 10"],
}

export function goalIdea(kind: GoalKind | undefined, months: number): GoalIdea {
    if (kind === "emergency")
        return { mix: "No shares: you may need it any day.", groups: ["liquid"], sources: ["Savings account or sweep-in FD"] }
    const idea = BY_YEARS.find(b => months / 12 <= b.upTo)!.idea
    return { ...idea, sources: [...(EXTRA[kind ?? "other"] ?? []), ...idea.sources] }
}
