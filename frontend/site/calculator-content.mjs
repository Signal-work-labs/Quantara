// Public allowlist only. The private calculator route, saved goals and tax tools stay unchanged.
export const CALCULATOR_BASE = "/tools/calculators/"
const money = { min: 0, max: 100_000_000, step: 1 }
const positiveMoney = { ...money, min: 1 }
const rate = { min: 0, max: 30, step: 0.01 }
const years = { min: 1, max: 60, step: 1 }

export const PUBLIC_CALCULATORS = [
    {
        id: "sip", title: "SIP calculator", description: "Estimate the future value of a monthly SIP in rupees, contributions and projected growth. Change the amount, assumed return and years.",
        fields: { amount: money, rate, years },
        formula: "For M rupees invested at the start of each month: FV = M × [((1 + r)^n − 1) / r] × (1 + r), where r is the entered annual rate divided by 12 (as a decimal) and n is the number of months. At 0% the value is M × n.",
        explanation: "Compare different contribution amounts or investment periods. A fixed assumed return is a modelling convenience, not a forecast. Actual mutual fund returns fluctuate; taxes, costs and inflation are not deducted.",
    },
    {
        id: "lumpsum", title: "Lumpsum investment calculator", description: "Estimate the future value and gain on a one-time investment in Indian rupees using an assumed annual compound return.",
        fields: { amount: money, rate, years },
        formula: "FV = P × (1 + r)^t, with principal P, annual return r as a decimal and t years. Gain = FV − P.",
        explanation: "Use this for a one-time investment scenario. There are no additional contributions, taxes, fees or inflation adjustments; actual returns can be below zero.",
    },
    {
        id: "cagr", title: "CAGR calculator", description: "Find the compound annual growth rate and total percentage return from a starting value, ending value and investment period.",
        fields: { start: positiveMoney, end: money, years },
        formula: "CAGR = [(ending value / starting value)^(1 / years) − 1] × 100. Absolute return = (ending value / starting value − 1) × 100.",
        explanation: "CAGR describes the constant annual rate that would connect two values. It does not measure volatility or account for deposits and withdrawals along the way; it is not XIRR.",
    },
    {
        id: "fd", title: "Fixed deposit (FD) calculator", description: "Estimate fixed deposit maturity and interest in rupees assuming quarterly compounding at the annual rate you enter.",
        fields: { amount: money, rate, years },
        formula: "Maturity = P × (1 + r / 4)^(4 × years), where r is the yearly interest rate as a decimal. Interest = maturity − deposit.",
        explanation: "This models a cumulative, quarterly-compounding FD. Check the actual bank's compounding, payout schedule and rate; TDS, tax, premature withdrawal penalties and deposit insurance limits are not included.",
    },
    {
        id: "swp", title: "SWP calculator", description: "Model monthly withdrawals from an investment corpus and see how long it can sustain them at an assumed constant return.",
        fields: { corpus: money, withdrawal: positiveMoney, rate, years },
        formula: "Each month, if the corpus can cover the withdrawal W, balance = (previous balance − W) × (1 + r / 12), where r is the entered annual rate as a decimal. Stop when the next full withdrawal cannot be funded or the horizon ends.",
        explanation: "This models withdrawals at the beginning of each month and counts only full withdrawals. Returns are constant and expenses, taxes and inflation are not included. Real sequence-of-returns risk can deplete money much sooner.",
    },
    {
        id: "retirement", title: "Retirement corpus calculator", description: "Estimate the retirement corpus, future monthly expenses and monthly SIP needed under your chosen inflation, lifespan and return assumptions.",
        fields: { age: { min: 18, max: 80, step: 1 }, retireAge: { min: 19, max: 100, step: 1 }, lifeAge: { min: 20, max: 120, step: 1 }, expense: money, inflation: { min: 0, max: 20, step: 0.01 }, preReturn: rate, postReturn: rate },
        formula: "Future monthly expense = today's expense × (1 + inflation)^(retirement age − current age). The corpus is the present value, at retirement, of beginning-of-month withdrawals through the planned age using the monthly inflation-adjusted post-retirement return. The SIP is the corpus divided by the future value of a ₹1 beginning-of-month contribution over the saving period.",
        explanation: "This scenario assumes zero existing savings and a fixed monthly SIP until retirement, then inflation-adjusted withdrawals. It ignores taxes, fees, other income, medical shocks and investment risk. It is an illustrative projection, not a retirement recommendation.",
    },
]
export function publicFields(calculator, page) {
    return calculator.fields.filter(field => Object.hasOwn(page.fields, field.key)).map(field => ({...field, ...page.fields[field.key]}))
}
export function validatePublicInput(page, fields, values) {
    for (const field of fields) {
        const value = values[field.key]
        if (!Number.isFinite(value) || value < field.min || value > field.max)
            return `${field.label}: enter a number from ${field.min} to ${field.max}.`
        if (field.step === 1 ? !Number.isInteger(value) : Math.abs(value * 100 - Math.round(value * 100)) > 1e-7)
            return `${field.label}: use ${field.step === 1 ? "a whole number" : "at most two decimal places"}.`
    }
    if (page.id === "retirement" && !(values.age < values.retireAge && values.retireAge < values.lifeAge))
        return "Current age must be less than retirement age, which must be less than the planned age."
    return ""
}
