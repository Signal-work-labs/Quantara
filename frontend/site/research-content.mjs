/** Standalone research tools: fictional worked examples, user-entered inputs, no market-data feed or API. */
export const RESEARCH_BASE = "/tools/research/"
const value = (key, label, initial, min = 0, max = 10_000_000, step = 0.01) => ({key, label, initial, min, max, step})
const pct = (v) => Number.isFinite(v) ? v.toFixed(2) + "%" : "Not meaningful"
const multiple = (v) => Number.isFinite(v) ? v.toFixed(2) + "×" : "Not meaningful"
const amount = n => "₹" + Math.round(n).toLocaleString("en-IN")
const ratio = (a,b) => b > 0 ? a / b : NaN

export const RESEARCH_TOOLS = [
    {
        id: "stock-checklist", title: "NSE stock research checklist", description: "Work through a practical Indian stock research checklist and calculate revenue growth, profit margin, leverage, P/E and cash-flow conversion from your own figures.",
        intro: "Use figures from the same company's annual financial statements for comparable periods. Start with this fictional business example, then replace the numbers with figures from official filings.",
        fields: [
            value("revenuePrior", "Previous annual revenue (₹ crore)", 800, 1),
            value("revenue", "Latest annual revenue (₹ crore)", 1000, 1),
            value("profit", "Latest annual net profit (₹ crore)", 120, -10_000_000),
            value("operatingCash", "Annual cash from operations (₹ crore)", 140, -10_000_000),
            value("debt", "Total interest-bearing debt (₹ crore)", 300),
            value("equity", "Shareholders’ equity (₹ crore)", 600, -10_000_000),
            value("marketCap", "Market capitalisation (₹ crore)", 2400, 1),
        ],
        results: v => [
            {label:"Revenue growth", value:pct((ratio(v.revenue,v.revenuePrior)-1)*100)},
            {label:"Net profit margin", value:pct(ratio(v.profit,v.revenue)*100)},
            {label:"Debt-to-equity", value:multiple(ratio(v.debt,v.equity))},
            {label:"Price-to-earnings (P/E)", value:multiple(ratio(v.marketCap,v.profit))},
            {label:"Operating cash flow / net profit", value:multiple(ratio(v.operatingCash,v.profit))},
        ],
        checklist: [
            "Read the latest annual report and verify the reporting period and units.",
            "Understand how the company earns revenue, its customers and major competitors.",
            "Compare revenue and margins with prior years, including one-off items.",
            "Review cash flows, borrowings, debt maturity and interest obligations.",
            "Compare valuation with relevant peers and the company's own history.",
            "Check governance, related-party transactions, risks and official announcements.",
        ],
        method: "Revenue growth = (latest / previous revenue − 1) × 100. Margin = net profit / revenue × 100. Debt-to-equity = interest-bearing debt / shareholders’ equity. P/E = market capitalisation / annual net profit. Cash conversion = operating cash flow / net profit. The tool shows “Not meaningful” for ratios with a non-positive denominator.",
        limits: "A ratio is a starting point for investigation, not a quality grade or buy/sell signal. Use consistent consolidated or standalone figures and a matching valuation date; industry norms, exceptional items, negative earnings and financial-sector balance sheets require context.",
        sources: [
            ["NSE – company financial results", "https://www.nseindia.com/companies-listing/corporate-filings-financial-results"],
            ["SEBI Investor – understanding fundamental analysis", "https://investor.sebi.gov.in/tech_fund_analysis.html"],
        ],
    },
    {
        id: "fund-comparison", title: "Indian mutual fund comparison worksheet", description: "Compare two mutual fund growth-option NAV histories and expense ratios over the same period, using values from fund fact sheets rather than promised returns.",
        intro: "Use two fictional funds to see how the worksheet works. For a fair comparison replace their values with the same date range, currency and comparable fund categories and plan types.",
        fields: [
            value("years", "Years between NAV observations", 5, 1, 60, 1),
            value("aStart", "Fund A starting NAV (₹)", 100, 0.01),
            value("aEnd", "Fund A ending NAV (₹)", 160, 0.01),
            value("aTer", "Fund A annual expense ratio (%)", 0.5, 0, 5),
            value("bStart", "Fund B starting NAV (₹)", 100, 0.01),
            value("bEnd", "Fund B ending NAV (₹)", 150, 0.01),
            value("bTer", "Fund B annual expense ratio (%)", 0.8, 0, 5),
        ],
        results: v => {
            const a = (Math.pow(v.aEnd/v.aStart,1/v.years)-1)*100
            const b = (Math.pow(v.bEnd/v.bStart,1/v.years)-1)*100
            return [
                {label:"Fund A annualised NAV growth", value:pct(a)},
                {label:"Fund B annualised NAV growth", value:pct(b)},
                {label:"A minus B annualised growth", value:(a-b).toFixed(2)+" percentage points"},
                {label:"A minus B expense ratio", value:(v.aTer-v.bTer).toFixed(2)+" percentage points"},
            ]
        },
        checklist: [
            "Compare funds from the same category over identical dates.",
            "Confirm direct/regular plan and growth option in both public fact sheets.",
            "Read each scheme’s current Riskometer and benchmark.",
            "Compare fees, portfolio overlap, consistency and benchmark performance.",
            "Check exit loads, taxes, investment horizon and scheme documents separately.",
        ],
        method: "Annualised growth = [(ending NAV / starting NAV)^(1 / years) − 1] × 100. Expense ratio difference is the percentage-point spread. Historical NAV already reflects recurring fund expenses; subtracting the entered expense ratio again would double count them.",
        limits: "Use comparable growth-option NAVs and dates. Payout options, cash contributions and withdrawals, taxes and account-level fees need different calculations. No winner or recommendation is produced; historical growth alone does not establish fund suitability.",
        sources: [
            ["AMFI – total expense ratio", "https://www.amfiindia.com/investor/knowledge-center-info?zoneName=expenseRatio"],
            ["AMFI – direct and regular plans", "https://www.amfiindia.com/investor/knowledge-center-info?zoneName=DirectPlan"],
            ["SEBI Investor – understanding the Riskometer", "https://investor.sebi.gov.in/riskometer.html"],
        ],
    },
    {
        id: "portfolio-diversification", title: "Portfolio diversification and asset allocation tool", description: "Visualise your portfolio’s asset-class mix in rupees, measure the largest category and compare with a simple fictional example.",
        intro: "Enter the current market value of each category, or use the fictional sample portfolio below. Include each holding only once and use one valuation date.",
        fields: [
            value("equity", "Equity and equity funds (₹)", 600000, 0, 100_000_000, 1),
            value("debt", "Debt and fixed-income (₹)", 250000, 0, 100_000_000, 1),
            value("gold", "Gold (₹)", 100000, 0, 100_000_000, 1),
            value("cash", "Cash and cash equivalents (₹)", 50000, 0, 100_000_000, 1),
            value("other", "Other assets (₹)", 0, 0, 100_000_000, 1),
        ],
        results: v => {
            const categories = [["Equity",v.equity],["Debt",v.debt],["Gold",v.gold],["Cash",v.cash],["Other",v.other]]
            const total = categories.reduce((s,[,n])=>s+n,0)
            const max = Math.max(...categories.map(([,n])=>n))
            return [
                {label:"Portfolio total",value:amount(total)},
                {label:"Largest asset-class share",value:total ? pct(max/total*100) : "No portfolio entered"},
                ...categories.map(([label,n]) => ({label,value:total ? pct(n/total*100) : "—",share:total ? n/total*100 : 0})),
            ]
        },
        checklist: [
            "Use current market values, not just original purchase amounts.",
            "Avoid double-counting underlying assets in funds and other accounts.",
            "Review concentration by individual company, fund, sector and geography separately.",
            "Consider your time horizon, liquidity needs and risk tolerance before changing the mix.",
        ],
        method: "Portfolio total is the sum of the five categories. Asset-class weight = category value / total × 100. The largest share shows the highest weight, without recommending any target. Small rounding differences can make displayed weights sum to more or less than 100%.",
        limits: "Diversification by asset class is only one dimension of risk. The tool does not measure correlation, drawdown, fund overlap or individual holding concentration, does not set a target allocation, and does not suggest trades. Negative balances and debt liabilities are not included; this is an asset mix, not net worth.",
        sources: [
            ["SEBI Investor – considerations before investing", "https://investor.sebi.gov.in/investment-thingsbeforeinv.html"],
        ],
    },
]

export function validateResearch(tool, values) {
    for (const f of tool.fields) {
        const n = values[f.key]
        if (!Number.isFinite(n) || n < f.min || n > f.max) return `${f.label}: enter a number from ${f.min} to ${f.max}.`
        if (f.step === 1 ? !Number.isInteger(n) : Math.abs(n * 100 - Math.round(n * 100)) > 1e-5)
            return `${f.label}: use ${f.step === 1 ? "a whole number" : "at most two decimal places"}.`
    }
    return ""
}
