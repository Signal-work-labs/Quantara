/**
 * The long walkthrough: every page and its main options, signed in as the read-only demo account on a running site.
 *   SITE=https://<your domain> node_modules/.bin/playwright test -c demo/live.config.ts demo/walkthrough.spec.ts
 * Writes a 1920x1080 WebM to demo/out/ and a still per step to demo/out/walk/. The site's address comes only from SITE.
 *
 * Narrated (macOS only; see demo/narration/): python3 demo/narration/voice.py, then record with
 *   NARRATION=demo/narration/out/durs.json, then python3 demo/narration/mix.py demo/out/<video>.webm demo/out/walk/timings.json out.mp4
 * Without NARRATION, captions carry the story (no sound). Kosh's answer is replayed, so no AI is called. The demo
 * account is read-only on the server, so nothing in it changes. Buy/Hold/Avoid labels on real stocks, and the names in the
 * monthly plan's buy/sell/look-again lists, are blurred: a published
 * video shouldn't read as a call on a real company.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { test, type Locator, type Page } from '@playwright/test'

const SITE = process.env.SITE ?? ''
const BAR = 104  // caption bar height; the app is squeezed above it, as in the reference walkthrough

const kosh = `**Your mix, in short**

- About **70%** is in shares and equity funds, **20%** in debt and cash, **10%** in gold.
- Banks and IT are your two biggest sectors, together about **40%** of the stocks.
- Your index fund and flexi cap fund share many of the same large companies.

To spread risk, new money could go to the parts below your target mix. Research and learning, not personalised advice.`

// ---- what the viewer sees on top of the app ---------------------------------------------------------------

async function overlay(page: Page) {
    await page.addInitScript(`window.walkBar = ${drawBar.toString()}`)
    await page.addInitScript(barHeight => {
        const verdict = /^(strong buy|buy|hold|avoid|sell|strong sell|keep holding|candidate to buy|add more|trim)\b/i
        const blur = () => {
            if (location.pathname.startsWith('/deals')) return  // a deal's buy or sell side is a fact, not a call
            // the monthly plan names real funds and stocks to buy, trim or look at again: blur the names, keep the amounts
            // the AI assistants card prints the server's own address, which stays out of the video
            for (const el of document.querySelectorAll<HTMLElement>('main span.font-mono')) if (/^https?:\/\//.test(el.textContent ?? '')) el.style.filter = 'blur(6px)'
            if (location.pathname === '/plan')
                for (const el of document.querySelectorAll<HTMLElement>('main li label span.font-medium.text-foreground')) el.style.filter = 'blur(6px)'
            for (const el of document.querySelectorAll<HTMLElement>('main span, main p, main td, main div, main h3, main button, main a')) {
                if (el.dataset.walkBlur || el.closest('h1,h2,[role=tablist],nav,label,#walk-bar') || el.querySelector('h1,h2') || el.children.length > 2) continue
                const text = el.textContent?.trim() ?? ''
                if (text.length < 40 && (verdict.test(text) || text.startsWith('For you:'))) { el.dataset.walkBlur = '1'; el.style.filter = 'blur(6px)' }
            }
        }
        addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style')
            style.textContent = `
                .h-dvh{height:calc(100dvh - ${barHeight}px)!important}
                [class*="md:bottom-6"]{bottom:${barHeight + 24}px!important}
                [class*="sm:bottom-5"]{bottom:${barHeight + 20}px!important;max-height:calc(100dvh - ${barHeight + 40}px)!important}
                #walk-bar{position:fixed;inset:auto 0 0 0;height:${barHeight}px;z-index:2147483646;background:#12201d;color:#fff;
                    display:flex;align-items:center;gap:28px;padding:0 40px;font-family:Poppins,system-ui,sans-serif}
                #walk-bar .chip{min-width:150px;text-align:center;background:hsl(175 55% 62%);color:#0b1714;font-weight:600;font-size:20px;
                    padding:8px 18px;border-radius:8px}
                #walk-bar .title{font-weight:600;font-size:28px;line-height:1.2}
                #walk-bar .text{font-size:20px;opacity:.85;margin-top:4px;font-family:Lato,system-ui,sans-serif}
                #walk-bar .count{margin-left:auto;font-size:18px;opacity:.7;font-variant-numeric:tabular-nums}
                #walk-bar .progress{position:absolute;left:0;top:-4px;height:4px;background:hsl(175 55% 62%);transition:width .6s}
                #walk-ring{position:fixed;z-index:2147483645;border:3px solid #f97316;border-radius:10px;pointer-events:none;
                    transition:all .35s ease;box-shadow:0 0 0 4px rgb(249 115 22 / .15)}
                #walk-cursor{position:fixed;width:24px;height:24px;margin:-4px 0 0 -4px;z-index:2147483647;pointer-events:none;
                    transition:transform .12s}
                #walk-title{position:fixed;inset:0;z-index:2147483647;background:#12201d;color:#fff;display:flex;flex-direction:column;
                    justify-content:center;padding:0 200px;font-family:Lato,system-ui,sans-serif}
                #walk-title h1{font:700 88px/1.1 Poppins,system-ui,sans-serif;letter-spacing:-.02em;margin:0 0 36px}
                #walk-title p{font-size:30px;opacity:.85;margin:0 0 14px;max-width:1300px}`
            document.head.append(style)
            const cursor = Object.assign(document.createElement('div'), { id: 'walk-cursor' })
            cursor.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M3 2l7 19 2.6-7.6L20 11z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>'
            document.body.append(cursor)
            addEventListener('mousemove', e => { cursor.style.left = `${e.clientX}px`; cursor.style.top = `${e.clientY}px` })
            addEventListener('mousedown', () => { cursor.style.transform = 'scale(.8)' })
            addEventListener('mouseup', () => { cursor.style.transform = '' })
            ;(window as unknown as { walkBar: () => void }).walkBar()
            new MutationObserver(blur).observe(document.body, { childList: true, subtree: true, characterData: true })
        })
    }, BAR)
}

let total = 0
let done = 0
const failed: string[] = []

async function bar(page: Page, chip: string, title: string, text: string) {
    await page.evaluate(state => {
        localStorage.setItem('walk-bar', JSON.stringify(state))
        ;(window as unknown as { walkBar: () => void }).walkBar()
    }, [chip, title, text, String(done), String(total)])
}

function drawBar() {
    const saved = localStorage.getItem('walk-bar')
    if (!saved) return
    const [chip, title, text, n, of] = JSON.parse(saved) as string[]
    {
        let el = document.getElementById('walk-bar')
        if (!el) {
            el = Object.assign(document.createElement('div'), { id: 'walk-bar' })
            el.innerHTML = '<div class="progress"></div><div class="chip"></div><div><div class="title"></div><div class="text"></div></div><div class="count"></div>'
            document.body.append(el)
        }
        el.querySelector('.chip')!.textContent = chip
        el.querySelector('.title')!.textContent = title
        el.querySelector('.text')!.textContent = text
        el.querySelector('.count')!.textContent = `${n} / ${of}`
        ;(el.querySelector('.progress') as HTMLElement).style.width = `${(Number(n) / Number(of)) * 100}%`
    }
}

async function ring(page: Page, target: Locator | null) {
    const box = target ? await target.boundingBox() : null
    await page.evaluate(b => {
        let el = document.getElementById('walk-ring')
        if (!b) { el?.remove(); return }
        if (!el) { el = Object.assign(document.createElement('div'), { id: 'walk-ring' }); document.body.append(el) }
        Object.assign(el.style, { left: `${b.x - 6}px`, top: `${b.y - 6}px`, width: `${b.width + 12}px`, height: `${b.height + 12}px` })
    }, box && { x: box.x, y: box.y, width: Math.min(box.width, 1920 - box.x - 20), height: Math.min(box.height, 1080 - BAR - box.y - 20) })
}

async function point(page: Page, target: Locator) {
    await target.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    const box = await target.boundingBox()
    if (box) await page.mouse.move(box.x + Math.min(box.width / 2, 120), box.y + Math.min(box.height / 2, 24), { steps: 30 })
    await ring(page, target)
    await page.waitForTimeout(500)
}

async function click(page: Page, target: Locator) {
    await point(page, target)
    await target.click()
    await page.waitForTimeout(400)
}

// ---- the script ----------------------------------------------------------------------------------------------

type Step = { chip: string; title: string; text: string; hold?: number; run: (page: Page) => Promise<void | false> }

const region = (page: Page, name: string | RegExp) => page.getByRole('region', { name }).filter({ visible: true }).first()
const tab = (page: Page, name: string) =>
    page.getByRole('tab', { name, exact: true }).or(page.getByRole('button', { name, exact: true }))
        .or(page.getByRole('main').getByRole('link', { name, exact: true })).filter({ visible: true }).first()
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const go = async (page: Page, link: string, heading: string | RegExp, path: string) => {
    const a = nav(page).getByRole('link', { name: link, exact: true })
    if (await a.isVisible().catch(() => false)) await click(page, a)
    else await page.goto(`${SITE}${path}`)
    await page.getByRole('heading', { name: heading, level: 1 }).waitFor({ timeout: 30_000 })
    await page.waitForTimeout(1200)
}
const top = (page: Page) => page.evaluate(() => document.querySelector('main')?.scrollTo({ top: 0 }))

const STEPS: Step[] = [
    // Start
    { chip: 'Start', title: 'Sign in', text: 'Email and password, Google, or the demo: a made-up investor, no account needed.', run: async page => {
        await page.goto(`${SITE}/login`)
        await page.getByRole('button', { name: /try the demo/i }).waitFor()
        await point(page, page.getByRole('button', { name: /try the demo/i }))
        await page.waitForTimeout(1500)
        await page.getByRole('button', { name: /try the demo/i }).click()
        await page.getByRole('heading', { name: 'Home', level: 1 }).waitFor({ timeout: 30_000 })
        await page.waitForTimeout(1500)
    } },
    // Home
    { chip: 'Home', title: 'Get started', text: 'Four steps set the app up for you: holdings, risk level, monthly amount and insurance.', run: async page => {
        await point(page, region(page, 'Get started'))
    } },
    { chip: 'Home', title: 'What changed', text: 'The market today and anything new for what you hold or follow since your last visit.', run: async page => {
        await point(page, region(page, 'What changed'))
    } },
    { chip: 'Home', title: 'Watchlist', text: 'Stocks you follow, with price, risk and the latest signal.', run: async page => {
        await point(page, region(page, 'Watchlist'))
    } },
    { chip: 'Home', title: 'This month', text: "Steps left in the monthly plan, and whether your family's insurance is enough.", run: async page => {
        await point(page, region(page, /^This month/))
    } },
    { chip: 'Home', title: 'Your money', text: 'Every portfolio, fund and other savings in one total, with today\'s change.', run: async page => {
        await point(page, region(page, /^Your money/))
    } },
    { chip: 'Home', title: 'Ideas for your risk level', text: 'Stocks that match your risk level, scored on research, signals and fit. Labels are blurred in this video.', run: async page => {
        await point(page, region(page, /^Ideas for/))
    } },
    { chip: 'Home', title: 'Alerts', text: 'The bell collects price alerts, results dates and reminders you set.', run: async page => {
        await top(page)
        await click(page, page.getByRole('button', { name: /alerts|notifications/i }).first())
        await page.waitForTimeout(1500)
        await page.keyboard.press('Escape')
    } },
    // Markets
    { chip: 'Markets', title: 'Markets overview', text: 'Sector indices, top gainers and losers, breadth and money from institutions.', run: async page => {
        await go(page, 'Markets', 'Markets overview', '/markets')
        await point(page, region(page, 'Sector indices'))
    } },
    { chip: 'Markets', title: 'Breadth and flows', text: 'How many stocks rose or fell, and what foreign and domestic institutions bought.', run: async page => {
        await point(page, region(page, 'Market breadth'))
        await page.waitForTimeout(800)
        await point(page, region(page, 'Institutional flows'))
    } },
    { chip: 'Markets', title: 'Events', text: 'Results dates and corporate actions, your holdings first. Set a reminder on any of them.', run: async page => {
        await go(page, 'Events', 'Events', '/events')
        await point(page, region(page, 'Your holdings'))
        await page.waitForTimeout(600)
        await point(page, page.getByRole('button', { name: /^Set reminder/ }).first())
    } },
    { chip: 'Markets', title: 'IPOs', text: "Every open and coming IPO from SEBI and NSE, with price band, lot size and dates.", run: async page => {
        await go(page, 'IPOs', 'IPOs', '/ipos')
        await point(page, region(page, /IPOs$/))
    } },
    { chip: 'Markets', title: 'How recent listings did', text: 'Issue price, listing-day gain and the return since, for the last 90 days of listings.', run: async page => {
        await point(page, region(page, 'How recent listings did'))
    } },
    { chip: 'Markets', title: 'Indices & ETFs', text: 'Every NSE index with its P/E, P/B and dividend yield, and the ETFs that track them.', run: async page => {
        await go(page, 'Indices & ETFs', 'Indices & ETFs', '/indices')
        await click(page, page.getByRole('button', { name: 'Sectoral Indices' }).or(page.getByRole('tab', { name: 'Sectoral Indices' })).first())
        await page.waitForTimeout(1200)
    } },
    { chip: 'Markets', title: 'Filings', text: 'Company announcements to the exchange, by day and by type, each with its PDF.', run: async page => {
        await go(page, 'Filings', 'Filings', '/filings')
        await click(page, page.getByRole('radio', { name: '7 days' }).or(page.getByRole('button', { name: '7 days' })).or(page.getByRole('tab', { name: '7 days' })).first())
        await page.waitForTimeout(1500)
        await click(page, page.getByRole('button', { name: /^Outcome of Board Meeting/ }).first())
        await page.waitForTimeout(1200)
    } },
    { chip: 'Markets', title: 'Earnings calls', text: 'Transcripts, recordings and schedules, with a short AI summary of each call.', run: async page => {
        await go(page, 'Earnings calls', 'Earnings calls', '/concalls')
        await point(page, region(page, /calls$/))
    } },
    { chip: 'Markets', title: 'Bulk & block deals', text: 'Large trades by named buyers and sellers, filtered by period, type and side.', run: async page => {
        await go(page, 'Bulk & block deals', 'Bulk & block deals', '/deals')
        await click(page, page.getByRole('button', { name: 'Block', exact: true }).first())
        await page.waitForTimeout(1200)
    } },
    // Research
    { chip: 'Research', title: 'Find stocks', text: 'Screen over 3,000 Indian and US stocks, or start from a ready-made screen.', run: async page => {
        await go(page, 'Find stocks', 'Find stocks', '/explorer')
        await click(page, page.getByRole('button', { name: 'Quality compounders' }))
        await page.waitForTimeout(1500)
    } },
    { chip: 'Research', title: 'Filters, table or cards', text: 'Set your own rules, switch to cards, and export the list.', run: async page => {
        await point(page, page.getByRole('main').getByRole('button', { name: /^Filters/ }))
        await click(page, tab(page, 'Cards'))
        await page.waitForTimeout(1200)
    } },
    { chip: 'Research', title: 'A stock\'s verdict', text: 'Buy, Hold or Avoid for your risk level, the score behind it, pros and cons. Blurred here.', hold: 3200, run: async page => {
        await page.goto(`${SITE}/research/RELIANCE.NS`)
        await page.getByRole('heading', { level: 1 }).first().waitFor()
        await page.waitForTimeout(2000)
        await point(page, region(page, 'Verdict'))
    } },
    { chip: 'Research', title: 'Charts', text: 'Line or candles, from one month to five years.', run: async page => {
        await click(page, tab(page, 'Charts'))
        await click(page, page.getByText('5Y', { exact: true }).first())
        await page.waitForTimeout(1200)
    } },
    { chip: 'Research', title: 'Against peers', text: 'The same numbers for the companies it competes with.', run: async page => {
        await click(page, tab(page, 'Against peers'))
        await page.waitForTimeout(800)
        await point(page, region(page, 'Peers'))
    } },
    { chip: 'Research', title: 'Technicals and holders', text: 'RSI, moving averages and MACD; what promoters, foreign and domestic funds own.', run: async page => {
        await click(page, tab(page, 'Technicals & holders'))
        await page.waitForTimeout(800)
        await point(page, region(page, 'Shareholding pattern'))
    } },
    { chip: 'Research', title: 'Research and filings', text: 'A written report with risk factors, and the latest earnings-call transcript.', run: async page => {
        await click(page, tab(page, 'Research & filings'))
        await page.waitForTimeout(800)
        await point(page, region(page, 'Research'))
    } },
    { chip: 'Research', title: 'Price alert', text: 'Get told when a stock crosses a price you choose.', run: async page => {
        await click(page, tab(page, 'Verdict'))
        await point(page, region(page, 'Price alert'))
    } },
    { chip: 'Research', title: 'Mutual funds', text: 'Every live fund by peer group, direct or regular, sorted by its track record.', run: async page => {
        await go(page, 'Mutual funds', 'Mutual funds', '/funds')
        await click(page, page.getByRole('button', { name: /^Flexi Cap\s*\d/ }).filter({ visible: true }).first())
        await page.waitForTimeout(1500)
    } },
    { chip: 'Research', title: 'Compare', text: 'Put stocks side by side on the numbers that matter.', run: async page => {
        await go(page, 'Compare', 'Compare', '/compare')
        await click(page, page.getByRole('button', { name: 'Add TCS.NS' }))
        await click(page, page.getByRole('button', { name: 'Add INFY.NS' }))
        await page.waitForTimeout(1500)
    } },
    { chip: 'Research', title: 'Risk breakdown', text: 'Where a stock\'s risk comes from: price swings, debt, valuation and more.', run: async page => {
        await go(page, 'Risk breakdown', 'Risk breakdown', '/risk')
        await click(page, page.getByRole('button', { name: 'TCS', exact: true }))
        await page.waitForTimeout(1500)
    } },
    { chip: 'Research', title: 'Signals', text: 'Bulk deals, insider buying and price moves, as they happen.', run: async page => {
        await go(page, 'Signals', 'Signals', '/signals')
        await point(page, region(page, /signals$/))
    } },
    // Kosh
    { chip: 'Kosh', title: 'Ask Kosh', text: 'The research assistant answers from your holdings and Quantara\'s data. Replayed here.', hold: 4500, run: async page => {
        await click(page, page.getByRole('button', { name: 'Open Kosh, the research assistant' }))
        const box = page.getByRole('textbox').last()
        await click(page, box)
        await box.pressSequentially('How spread out is my portfolio?', { delay: 45 })
        await click(page, page.getByRole('button', { name: 'Send', exact: true }))
        await page.getByText('Your mix, in short').waitFor()
        await ring(page, null)
    } },
    { chip: 'Kosh', title: 'Chats', text: 'Saved chats you can open again or share with signed-in users.', run: async page => {
        await page.getByRole('button', { name: 'Close assistant' }).click().catch(() => page.keyboard.press('Escape'))
        await go(page, 'Chats', 'Chats', '/gallery')
        await point(page, region(page, 'Your chats'))
    } },
    // Portfolio
    { chip: 'Portfolio', title: 'Portfolios', text: 'Add holdings by hand, from a broker file or your CAS; see them all together.', run: async page => {
        await go(page, 'Portfolios', 'Portfolios', '/portfolios')
        await point(page, region(page, /^All \d+ portfolios together/))
    } },
    { chip: 'Portfolio', title: 'Value over time', text: 'What your money was worth, day by day.', run: async page => {
        await point(page, region(page, 'Value over time'))
    } },
    { chip: 'Portfolio', title: 'Balance check', text: 'Your mix against your target, and the biggest exposures counting what your funds own.', run: async page => {
        await point(page, region(page, 'Balance across all portfolios'))
    } },
    { chip: 'Portfolio', title: 'Dividends and laggards', text: 'Income from dividends, and holdings falling behind their peers.', run: async page => {
        await point(page, region(page, 'Dividend income'))
        await page.waitForTimeout(800)
        await point(page, region(page, 'Lagging their peers'))
    } },
    { chip: 'Portfolio', title: 'Other savings', text: 'FDs, gold, property: anything outside the market counts toward your total.', run: async page => {
        await point(page, region(page, 'Other savings'))
    } },
    { chip: 'Portfolio', title: 'Simulation', text: 'Try a mix before you buy it: ten years under stress, base and optimistic markets.', run: async page => {
        await go(page, 'Simulation', 'Simulation', '/simulation')
        await click(page, tab(page, 'Stress'))
        await page.waitForTimeout(1500)
        await point(page, region(page, /^Value over/))
    } },
    { chip: 'Portfolio', title: 'Tax harvesting', text: 'Book gains within the ₹1.25 lakh yearly tax-free limit, and losses to offset them.', run: async page => {
        await go(page, 'Tax harvesting', 'Tax harvesting', '/tax')
        await point(page, region(page, 'Mutual fund gains'))
    } },
    // Plan
    { chip: 'Plan', title: 'Monthly plan', text: 'What to buy with this month\'s SIP, what to trim and what to look at again.', run: async page => {
        await go(page, 'Monthly plan', 'Monthly plan', '/plan')
        const amount = page.getByRole('spinbutton').first()
        await click(page, amount)
        await amount.pressSequentially('25000', { delay: 80 })
        await click(page, page.getByRole('button', { name: 'Update plan' }))
        await page.waitForTimeout(1500)
        await point(page, region(page, 'Buy'))
    } },
    { chip: 'Plan', title: 'Insurance cover', text: 'How much life and health cover your household needs, and the gaps to close.', run: async page => {
        await go(page, 'Insurance cover', 'Insurance cover', '/insurance')
        await point(page, region(page, 'Your household'))
    } },
    { chip: 'Plan', title: 'Calculators', text: 'SIP, lumpsum, SWP, FD, PPF, retirement, income tax, capital gains, HRA and EPF.', run: async page => {
        await go(page, 'Calculators', 'Calculators', '/calculators')
        await click(page, page.getByRole('button', { name: 'Retirement', exact: true }))
        await page.waitForTimeout(1500)
    } },
    { chip: 'Plan', title: 'Goals', text: 'A house, education, an emergency fund: what each costs by then and what to invest a month.', run: async page => {
        await click(page, page.getByRole('button', { name: 'Goals', exact: true }))
        await page.waitForTimeout(1200)
        await point(page, region(page, 'Your goals'))
    } },
    { chip: 'Plan', title: 'Where to invest for a goal', text: 'The mix for the years left, the top funds in each group, and FD, RD, PPF or Sukanya options.', hold: 3600, run: async page => {
        const open = page.getByRole('button', { name: 'Where to invest for it' }).first()
        if (!await open.isVisible().catch(() => false)) return false  // goal kinds not on this site yet
        await click(page, open)
        await page.waitForTimeout(1500)
    } },
    // Settings
    { chip: 'Settings', title: 'Settings', text: 'Theme, email alerts, and tokens to use Quantara from Claude or other AI assistants.', run: async page => {
        await top(page)
        await click(page, page.getByRole('button', { name: 'Account menu' }))
        await click(page, page.getByRole('menuitem', { name: 'Settings' }))
        await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor()
        await point(page, region(page, 'AI assistants (MCP)'))
    } },
    { chip: 'Settings', title: 'Account', text: 'Risk profile, password, two-factor login, passkeys, recent activity and your data.', run: async page => {
        await click(page, page.getByRole('button', { name: 'Account menu' }))
        await click(page, page.getByRole('menuitem', { name: 'Account' }))
        await page.getByRole('heading', { name: 'Account', level: 1 }).waitFor()
        await point(page, region(page, 'Risk profile'))
        await page.waitForTimeout(900)
        await point(page, region(page, 'Your data'))
    } },
    { chip: 'Settings', title: 'Sign out', text: 'From the account menu, on any page.', run: async page => {
        await top(page)
        await click(page, page.getByRole('button', { name: 'Account menu' }))
        await point(page, page.getByRole('menuitem', { name: 'Sign out' }))
        await page.waitForTimeout(900)
        await page.getByRole('menuitem', { name: 'Sign out' }).click()
        await page.waitForURL(/\/login/)
        await ring(page, null)
    } },
]

async function card(page: Page, title: string, lines: string[], ms: number) {
    await page.evaluate(([title, lines]) => {
        const el = Object.assign(document.createElement('div'), { id: 'walk-title' })
        el.innerHTML = `<h1></h1>${(lines as string[]).map(() => '<p></p>').join('')}`
        el.querySelector('h1')!.textContent = title as string
        el.querySelectorAll('p').forEach((p, i) => { p.textContent = (lines as string[])[i] })
        document.body.append(el)
    }, [title, lines] as const)
    await page.waitForTimeout(ms)
    await page.evaluate(() => document.getElementById('walk-title')?.remove())
}

// NARRATION: a JSON of clip lengths in seconds ({ durs: { intro, '01'…, outro } }); each step is held until its clip ends,
// and the time each clip should start is written to demo/out/walk/timings.json for mixing
const VOICE: Record<string, number> = process.env.NARRATION ? JSON.parse(readFileSync(process.env.NARRATION, 'utf8')).durs : {}
const said = (key: string) => (VOICE[key] ?? 0) * 1000 + (VOICE[key] ? 700 : 0)

test('full walkthrough', async ({ page }) => {
    test.skip(!SITE, 'set SITE to the site to record')
    const t0 = Date.now(), timings: { key: string; at: number }[] = []
    const mark = (key: string) => timings.push({ key, at: (Date.now() - t0) / 1000 })
    test.setTimeout(20 * 60_000)
    mkdirSync('demo/out/walk', { recursive: true })
    await overlay(page)
    // Kosh replays a fixed answer, so no AI is called; the demo account itself refuses changes
    await page.route('**/api/v1/chat/stream', async route => {
        await new Promise(r => setTimeout(r, 1500))
        await route.fulfill({ body: kosh, contentType: 'text/plain' })
    })
    // The demo is on the free plan, where Kosh is locked; the video shows it (with the replayed answer above)
    await page.route('**/api/v1/users/me', async route => {
        const res = await route.fetch()
        const me = await res.json().catch(() => null)
        await route.fulfill(me && Array.isArray(me.features) ? { response: res, json: { ...me, features: [...new Set([...me.features, 'kosh'])] } } : { response: res })
    })
    // The demo has no saved goals and can't save any: show two made-up ones
    const year = (n: number) => `${new Date().getFullYear() + n}-06-01`
    await page.route('**/api/v1/portfolio/goals', route => route.request().method() !== 'GET' ? route.fallback() : route.fulfill({ json: { goals: [
        { kind: 'child', name: "Daughter's college", target: 2500000, by: year(12), inflation: 6, return_pct: 12, set_aside: 150000, monthly_now: 8000 },
        { kind: 'emergency', name: 'Emergency fund', target: 300000, by: year(1), inflation: 0, return_pct: 6, set_aside: 120000, monthly_now: 10000 },
    ] } }))
    total = STEPS.length

    await page.goto(`${SITE}/login`)
    await page.evaluate(() => localStorage.removeItem('walk-bar'))
    mark('intro')
    await card(page, 'Quantara', ['A walkthrough of every page, from signing in to signing out.',
        'The investor shown is the made-up demo account. Kosh\'s answer is replayed, and Buy, Hold and Avoid labels on real stocks are blurred.',
        'Research and learning, not financial advice.'], Math.max(6000, said('intro')))

    for (const [i, s] of STEPS.entries()) {
        done += 1
        const key = String(i + 1).padStart(2, '0')
        await bar(page, s.chip, s.title, s.text)
        mark(key)
        const t = Date.now()
        const ran = await s.run(page).catch((e: Error) => { failed.push(`${done} ${s.title}: ${e.message.split('\n')[0]}`) })
        if (ran === false) { total -= 1; done -= 1; timings.pop(); continue }
        await bar(page, s.chip, s.title, s.text)  // a page load clears the bar; put it back
        await page.screenshot({ path: `demo/out/walk/${String(done).padStart(2, '0')}.png` })
        await page.waitForTimeout(Math.max(1200, (s.hold ?? 2800) - (Date.now() - t) / 3, said(key) - (Date.now() - t)))
    }
    await ring(page, null)
    console.log(failed.length ? `steps that failed:\n${failed.join('\n')}` : 'every step ran')
    mark('outro')
    await card(page, 'Quantara', ['Try the demo from the sign-in page, no account needed.', 'Research and learning, not financial advice.'], Math.max(4000, said('outro')))
    writeFileSync('demo/out/walk/timings.json', JSON.stringify(timings))
})
