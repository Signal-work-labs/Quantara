/** Plain-language definitions for the terms a first-time investor meets in the app. Shown by <Term>. */
export const GLOSSARY = {
    etf: { term: "ETF", meaning: "Exchange-traded fund: a basket of stocks, bonds or gold, often copying an index like the Nifty 50, that you buy and sell on the exchange like a single share." },
    nav: { term: "NAV", meaning: "Net asset value: what one unit of a fund is worth, i.e. everything it holds minus its costs, divided by its units. Mutual funds publish it once a day." },
    index: { term: "Index", meaning: "A group of stocks tracked as one number, like the Nifty 50 (50 of India's largest companies). It shows how that part of the market is doing." },
    pe: { term: "P/E", meaning: "Price to earnings: the share price divided by a year's profit per share. A P/E of 20 means paying ₹20 for each ₹1 of yearly profit. Lower can mean cheaper; compare within the same industry." },
    pb: { term: "P/B", meaning: "Price to book: the share price against what the company owns minus what it owes, per share. Below 1 means the market values it under its book value." },
    roe: { term: "ROE", meaning: "Return on equity: a year's profit as a share of the money shareholders have in the company. 15% or more is usually seen as good." },
    roce: { term: "ROCE", meaning: "Return on capital employed: profit before interest and tax as a share of all the money in the business, borrowed and owned." },
    marketCap: { term: "Market cap", meaning: "Market capitalisation: the share price times the number of shares, so what the whole company is worth on the market." },
    dividendYield: { term: "Dividend yield", meaning: "A year's dividends per share as a percentage of the share price. 2% means ₹2 a year for every ₹100 invested." },
    cagr: { term: "CAGR", meaning: "Compound annual growth rate: the steady yearly growth that takes a figure from its start to its end value. ₹100 becoming ₹133 in 3 years is about 10% a year." },
    xirr: { term: "XIRR", meaning: "Your yearly return, counting when each rupee went in or came out. It's the fair way to measure returns when you invested at different times." },
    strength: { term: "Strength", meaning: "How this stock's 1-year price change ranks among every NSE stock Quantara tracks, 0 to 100: 90 means it beat 90% of them. A ranking of past moves, not RSI and not a forecast." },
    rsi: { term: "RSI", meaning: "Relative strength index, 0 to 100, from the last 14 days' price moves. Above 70 means it rose fast (overbought); below 30, it fell fast (oversold)." },
    movingAverage: { term: "Moving average", meaning: "The average closing price over the last 20, 50 or 200 trading days. A price above its 200-day average is usually read as a rising trend." },
    macd: { term: "MACD", meaning: "Moving average convergence divergence: the gap between a 12-day and a 26-day average price. Crossing above its signal line is read as momentum turning up." },
    fii: { term: "FII", meaning: "Foreign institutional investors: overseas funds, banks and insurers buying Indian shares. Also called FPIs." },
    dii: { term: "DII", meaning: "Domestic institutional investors: Indian mutual funds, insurers, banks and pension funds." },
    promoters: { term: "Promoters", meaning: "The founders or parent company that control the business. A falling promoter stake is worth a closer look." },
} as const satisfies Record<string, { term: string; meaning: string }>

export type GlossaryKey = keyof typeof GLOSSARY
