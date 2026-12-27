/**
 * Records the product walkthrough on /welcome/: a scripted tour of the app on made-up sample data (no real user,
 * holdings or API). Run `node_modules/.bin/playwright test -c demo/playwright.config.ts`, then copy the video it prints.
 * The Product Hunt cut (spoken captions, 1920x1080 MP4): `demo/launch-video.sh`.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { test, type Locator, type Page } from '@playwright/test'

// LAUNCH=1: each caption is also spoken (macOS `say`); its start time goes to out/voice/cues.json for launch-video.sh
const LAUNCH = !!process.env.LAUNCH
const VOICE = process.env.VOICE || 'Rishi'
const cues: { at: number, file: string }[] = []
let started = 0
import cover from '../e2e/fixtures/protection.json' with { type: 'json' }

const now = new Date().toISOString()
const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i * 6)).toISOString().slice(0, 10)
const history = Array.from({ length: 60 }, (_, i) => {
    const close = 1180 + 60 * Math.sin(i / 7) + i * 1.8
    const open = close + (i % 2 ? 6 : -6)
    return { date: day(i), open, close, high: Math.max(open, close) + 5, low: Math.min(open, close) - 5, volume: 40000 + 900 * i }
})
const holdings = [
    { ticker: 'EXAMPLE.NS', name: 'Example Industries', sector: 'Industrials', currency: 'INR', shares: 40, avg_cost: 1050, price: 1290,
        market_value: 51600, cost_value: 42000, unrealized_pnl: 9600, unrealized_pnl_pct: 22.86, day_change: 620, weight_by_value: 41 },
    { ticker: 'SAMPLEBANK.NS', name: 'Sample Bank', sector: 'Banks', currency: 'INR', shares: 25, avg_cost: 1500, price: 1620,
        market_value: 40500, cost_value: 37500, unrealized_pnl: 3000, unrealized_pnl_pct: 8, day_change: -180, weight_by_value: 32 },
    { kind: 'fund', ticker: '200001', name: 'Example Flexi Cap Fund - Direct Plan - Growth', sector: 'Equity Scheme - Flexi Cap Fund',
        currency: 'INR', shares: 600, avg_cost: 48, price: 56, market_value: 33600, cost_value: 28800, unrealized_pnl: 4800,
        unrealized_pnl_pct: 16.67, day_change: 120, weight_by_value: 27 },
]
const totals = [{ currency: 'INR', market_value: 125700, cost_value: 108300, unrealized_pnl: 17400, unrealized_pnl_pct: 16.07,
    day_change: 560, sector_allocation: { Industrials: 41, Banks: 32, 'Flexi Cap': 27 } }]
const performance = { portfolio_id: 7, prices_as_of: now, weight_only_tickers: [], holdings, totals }
const answer = `**Hold, leaning Buy** for a moderate investor.

- **Score 72/100**: return on equity of **24%** and low debt.
- The price is up **12%** over the year, close to its 200-day average.
- **Main risk:** it's 41% of your portfolio, above your 35% limit for one company.

Watch the next quarterly results. Research, not personalised financial advice.`

async function sampleData(page: Page) {
    await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'demo@example.com', full_name: 'Demo' })))
    const json = (pattern: string, body: unknown) => page.route(pattern, route => route.fulfill({ json: body }))
    await json('**/api/v1/**', {})
    await json('**/api/v1/auth/refresh', { access_token: 'demo' })
    await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts')
        ? { alerts: [], unread_count: 0 }
        : { items: [
            { ticker: 'EXAMPLE.NS', name: 'Example Industries', price: '₹1,290.00', cap: '₹48,200 Cr', risk: 38, signal: 'Bullish', status: 'Buy', change_pct: 1.2 },
            { ticker: 'SAMPLEBANK.NS', name: 'Sample Bank', price: '₹1,620.00', cap: '₹2.1 L Cr', risk: 31, signal: 'Neutral', status: 'Hold', change_pct: -0.4 },
        ] } }))
    await json('**/api/v1/market/data-health', { prices_updated_at: now, prices_stale: false, directory_updated_at: now, directory_stale: false,
        market_state: 'closed', last_session: '2026-12-24' })
    const region = (name: string, index: string, value: number, change: string, second: string | null, sv: number | null, sc: string | null) =>
        ({ name, index_name: index, index_value: value, index_change: change, vix: 13.2, status: 'CLOSED',
            secondary_index_name: second, secondary_index_value: sv, secondary_index_change: sc })
    await json('**/api/v1/market/status', { vix: { value: 13.2, change_percent: -1.8, status: 'Calm' }, alerts: [],
        india_market: region('India', 'NIFTY 50', 26140.5, '+0.62%', 'SENSEX', 85420.3, '+0.55%'),
        us_market: region('US', 'S&P 500', 6890.2, '+0.31%', null, null, null) })
    await json('**/api/v1/recommendations', { total_count: 2, user_risk_level: 'Moderate', recommendations: [
        { ticker: 'EXAMPLE.NS', rank: 1, verdict: 'Buy', explanation: '', scores: { research_score: 80, signal_score: 70, risk_alignment_score: 75, macro_fit_score: 60, final_score: 72 },
            reasoning_metadata: { risk_score: 38, stock_sector: 'Industrials', score_weights: { research: 0.4, signal: 0.3, risk_alignment: 0.2, macro_fit: 0.1 } } },
        { ticker: 'SAMPLEBANK.NS', rank: 2, verdict: 'Hold', explanation: '', scores: { research_score: 70, signal_score: 55, risk_alignment_score: 80, macro_fit_score: 55, final_score: 66 },
            reasoning_metadata: { risk_score: 31, stock_sector: 'Banks', score_weights: { research: 0.4, signal: 0.3, risk_alignment: 0.2, macro_fit: 0.1 } } },
    ] })
    await json('**/api/v1/portfolio/', { total_count: 1, portfolios: [
        { id: 7, name: 'My investments', description: null, initial_investment: 108300, created_at: now, updated_at: now,
            positions: [{ ticker: 'EXAMPLE.NS', weight: 0.41, shares: 40, cost_basis: 1050 }, { ticker: 'SAMPLEBANK.NS', weight: 0.32, shares: 25, cost_basis: 1500 }],
            funds: [{ scheme_code: 200001, name: 'Example Flexi Cap Fund - Direct Plan - Growth', units: 600, cost_basis: 48 }] }] })
    await json('**/api/v1/portfolio/dividends', { funds: 1, non_payers: [],
        totals: [{ currency: 'INR', income: 1450, yield_pct: 1.6, yield_on_cost: 1.9 }],
        payers: [{ ticker: 'EXAMPLE.NS', name: 'Example Industries', currency: 'INR', shares: 40, per_share: 20, income: 800, yield_pct: 1.6, payments: 2, last_ex_date: '2026-08-10' },
            { ticker: 'SAMPLEBANK.NS', name: 'Sample Bank', currency: 'INR', shares: 25, per_share: 26, income: 650, yield_pct: 1.6, payments: 1, last_ex_date: '2026-07-02' }],
        upcoming: [{ ticker: 'EXAMPLE.NS', name: 'Example Industries', ex_date: '2027-01-14', per_share: 10, amount: 400, subject: 'Interim Dividend - Rs 10 Per Share' }] })
    await json('**/api/v1/portfolio/updates', { portfolios: [{ portfolio_id: 7, name: 'My investments', updates: {}, performance }] })
    await json('**/api/v1/portfolio/7/performance', performance)
    await json('**/api/v1/portfolio/action-plan**', { monthly: 15000, basis: 'your saved target mix', review_count: 1, steps: [
        { action: 'buy', kind: 'fund', code: '200001', name: 'Example Flexi Cap Fund - Direct Plan - Growth', amount: 9000, where: ['Coin'], why: "equity, this month's SIP" },
        { action: 'buy', kind: 'fund', code: '200002', name: 'Example Short Duration Fund - Direct Plan - Growth', amount: 6000, where: ['Coin'], why: "debt, this month's SIP" },
        { action: 'sell', kind: 'stock', code: 'EXAMPLE.NS', name: 'Example Industries', amount: 7600, where: ['Kite'], why: 'above your one-company limit; trims it back to the limit' },
    ] })
    await json('**/api/v1/protection', { profile: cover.profile, strategy: cover.strategy, saved_on: '2026-12-03', suggested: {} })
    await json('**/api/v1/stocks/search?**', { total_count: 1, stocks: [
        { ticker: 'EXAMPLE.NS', name: 'Example Industries', price: '₹1,290.00', cap: '₹48,200 Cr', sector: 'Industrials', tracked: true,
            risk: 38, pe: 21.4, roe_pct: 24, debt_to_equity: 0.2, dividend_yield_pct: 1.6, return_1y_pct: 12.3, beta: 0.9 }] })
    await json('**/api/v1/recommendations/EXAMPLE.NS/verdict', { verdict: 'Buy', final_score: 72, user_risk_level: 'Moderate', basis: 'data',
        sourced: true, missing: [], reasons: ['Return on equity of 24%', 'Low debt'], inputs: [
            { label: 'Return on equity', value: 24, state: 'used', points: 8, source: 'Annual report', as_of: '2026-09-30', basis: 'consolidated' },
            { label: 'Debt to equity', value: 0.2, state: 'used', points: 6, source: 'Annual report', as_of: '2026-09-30', basis: 'consolidated' }] })
    await json('**/api/v1/stocks/EXAMPLE.NS/history**', { ticker: 'EXAMPLE.NS', range: '1Y', change_pct: 12.3, points: history })
    await json('**/api/v1/chat/saved**', { token: 'demo' })
    await page.route('**/api/v1/chat/stream', async route => {
        await new Promise(r => setTimeout(r, 1500))  // Kosh "thinking"
        await route.fulfill({ body: answer, contentType: 'text/plain' })
    })
}

// A caption bar and a cursor dot: captions carry the story with the sound off, and recordings don't show the pointer
async function overlay(page: Page) {
    await page.addInitScript(() => {
        addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style')
            style.textContent = `#demo-caption{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;
                background:hsl(170 60% 18% / .94);color:#fff;font:600 20px/1.35 Poppins,system-ui,sans-serif;padding:12px 22px;
                border-radius:12px;box-shadow:0 8px 30px rgb(0 0 0 / .25);max-width:80vw;text-align:center;transition:opacity .3s}
                #demo-cursor{position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;z-index:2147483647;
                background:hsl(170 70% 35% / .35);border:2px solid hsl(170 70% 30%);pointer-events:none;transition:transform .15s}`
            document.head.append(style)
            const cursor = Object.assign(document.createElement('div'), { id: 'demo-cursor' })
            document.body.append(cursor)
            addEventListener('mousemove', e => { cursor.style.left = `${e.clientX}px`; cursor.style.top = `${e.clientY}px` })
            addEventListener('mousedown', () => { cursor.style.transform = 'scale(.7)' })
            addEventListener('mouseup', () => { cursor.style.transform = '' })
        })
    })
}

let shot = 0
async function caption(page: Page, text: string, hold = 2600) {
    await page.evaluate(t => {
        let el = document.getElementById('demo-caption')
        if (!el) { el = Object.assign(document.createElement('div'), { id: 'demo-caption' }); document.body.append(el) }
        el.textContent = t
    }, text)
    if (LAUNCH) {
        const file = `demo/out/voice/${String(shot + 1).padStart(2, '0')}.aiff`
        execFileSync('say', ['-v', VOICE, '-r', '170', '-o', file, text])
        const seconds = Number(/estimated duration: ([\d.]+)/.exec(execFileSync('afinfo', [file]).toString())?.[1] ?? 0)
        cues.push({ at: Date.now() - started, file })
        hold = Math.max(hold, seconds * 1000 + 700)  // let the line finish, then a breath
    }
    await page.waitForTimeout(600)
    await page.screenshot({ path: `demo/out/stills/${String(++shot).padStart(2, '0')}.png` })  // to check the cut without a video player
    await page.waitForTimeout(Math.max(0, hold - 600))
}

async function click(page: Page, target: Locator) {
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 25 })
    await page.waitForTimeout(250)
    await target.click()
}

async function scroll(page: Page, by: number) {
    for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, by / 10); await page.waitForTimeout(40) }
}

test('product walkthrough', async ({ page }) => {
    test.setTimeout(300_000)
    started = Date.now()  // the video starts with the page, just before this
    if (LAUNCH) mkdirSync('demo/out/voice', { recursive: true })
    await sampleData(page)
    await overlay(page)
    const nav = page.getByRole('navigation', { name: 'Main' })

    await page.goto('/')
    await page.getByRole('heading', { name: 'Home' }).waitFor()
    await page.mouse.move(640, 300)
    await caption(page, 'Quantara: your markets, money and plan in one place', 3200)
    await caption(page, 'Home shows the market today, the stocks you follow and ideas for you')
    await scroll(page, 500)
    await caption(page, 'Follow stocks, and see all your money in one view')

    await click(page, nav.getByRole('link', { name: 'Research', exact: true }))
    await page.getByText('Example Industries').first().waitFor()
    await caption(page, 'Research: screen Indian and US stocks by quality, value and risk', 2200)
    await page.goto('/research/EXAMPLE.NS')
    await page.getByText('Example Industries').first().waitFor()
    await caption(page, 'Each stock gets a plain Buy, Hold or Avoid verdict, and why', 3000)
    await scroll(page, 450)
    await caption(page, 'Charts, peers and the numbers behind the score, explained')

    await click(page, page.getByRole('button', { name: 'Open Kosh, the research assistant' }))
    await caption(page, 'Stuck? Ask Kosh, your research assistant', 1800)
    const box = page.getByLabel('Message')
    await click(page, box)
    await box.pressSequentially('Is Example Industries a buy for me?', { delay: 45 })
    await click(page, page.getByRole('button', { name: 'Send', exact: true }))
    await page.getByText('Hold, leaning Buy').waitFor()
    await caption(page, 'Kosh answers from Quantara\'s own data, in plain words', 4200)
    await click(page, page.getByRole('button', { name: 'Close assistant' }))

    await click(page, nav.getByRole('link', { name: 'Portfolio', exact: true }))
    await page.getByText('My investments').first().waitFor()
    await caption(page, 'Portfolio: add holdings by hand, from a broker file or your CAS', 3000)
    await scroll(page, 500)
    await caption(page, 'See your value, gains and what needs attention')

    await click(page, nav.getByRole('link', { name: 'Plan', exact: true }))
    await page.getByRole('region', { name: 'Buy' }).waitFor()
    await caption(page, 'Plan: a monthly checklist of what to buy, and what to trim', 3200)

    await click(page, page.getByRole('link', { name: 'Insurance cover' }).first())
    await caption(page, 'Insurance cover: what your family needs, and the gaps to close', 3200)

    await caption(page, LAUNCH ? 'Try the demo on our home page, no sign-up needed. Research and learning, not financial advice.'
        : 'Research and learning, not financial advice. Sign in to start.', 3500)
    if (LAUNCH) writeFileSync('demo/out/voice/cues.json', JSON.stringify(cues))
})
