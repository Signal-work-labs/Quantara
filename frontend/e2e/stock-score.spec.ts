import { expect, test } from "@playwright/test"

for (const width of [390, 1280]) {
    test(`stock score explains sourced, stale and missing values at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 })
        await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "test@example.com" })))
        await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
        await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "local-test" } }))
        await page.route("**/api/v1/stocks/search?**", route => route.fulfill({ json: {
            stocks: [{ ticker: "DEMO.NS", name: "Demo Industries", price: "₹90", cap: "N/A", sector: "Industrials", tracked: true }],
            total_count: 1,
        } }))
        await page.route("**/api/v1/recommendations/DEMO.NS/verdict", route => route.fulfill({ json: {
            verdict: "Hold", final_score: 68, reasons: [], missing: [], user_risk_level: "Moderate",
            basis: "data", sourced: true,
            inputs: [
                { label: "Return on equity", value: 24, state: "used", points: 8,
                    source: "Demo filing", source_url: "https://example.com/filing", as_of: "2026-09-30", basis: "consolidated" },
                { label: "Price / earnings", value: 12, state: "stale", points: null,
                    source: "Demo close", as_of: "2026-12-01", basis: "market" },
                { label: "Profit margin", value: null, state: "missing", points: null },
            ],
        } }))
        await page.goto("/research/DEMO.NS")
        await page.getByText("Why this score?", { exact: true }).click()
        await expect(page.getByRole("link", { name: "Demo filing" })).toHaveAttribute("href", "https://example.com/filing")
        await expect(page.getByText("+8 pts")).toBeVisible()
        await expect(page.getByText("Stale · excluded")).toBeVisible()
        await expect(page.getByText("Missing", { exact: true })).toBeVisible()
    })
}

test("dashboard match explains all four weighted inputs", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "test@example.com" })))
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "local-test" } }))
    await page.route("**/api/v1/recommendations", route => route.fulfill({ json: {
        recommendations: [{ ticker: "DEMO.NS", rank: 1, scores: {
            research_score: 80, signal_score: 60, risk_alignment_score: 75, macro_fit_score: 50, final_score: 70,
        }, explanation: "", reasoning_metadata: { risk_score: 40, stock_sector: "Industrials",
            score_weights: { research: 0.4, signal: 0.3, risk_alignment: 0.2, macro_fit: 0.1 },
        } }], total_count: 1, user_risk_level: "Moderate",
    } }))
    await page.goto("/")
    await page.getByLabel("Why DEMO.NS ranks #1").click()
    await expect(page.getByText("Research 80.0/100 · 40% weight")).toBeVisible()
    await expect(page.getByText("Sector fit 50.0/100 · 10% weight")).toBeVisible()
})

test("the price chart switches to candles with averages and volume", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "test@example.com" })))
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "local-test" } }))
    const points = Array.from({ length: 60 }, (_, i) => {
        const close = 100 + 10 * Math.sin(i / 6) + i / 3
        const open = close + (i % 2 ? 1.5 : -1.5)
        const day = new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10)
        return { date: day, open, close, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, volume: 1000 + 50 * i }
    })
    await page.route("**/api/v1/stocks/DEMO.NS/history**", route => route.fulfill({ json: {
        ticker: "DEMO.NS", range: "1Y", change_pct: 12.3, points,
    } }))
    await page.goto("/research/DEMO.NS")
    await page.getByRole("button", { name: "Candles" }).click()
    await expect(page.getByText("50-day average")).toBeVisible()
    await expect(page.locator(".recharts-bar-rectangle rect").first()).toBeAttached()
    const intraday = page.waitForRequest(r => r.url().includes("/stocks/DEMO.NS/history?range=1D"))
    await page.getByRole("group", { name: "Chart range" }).getByRole("button", { name: "1D" }).click()
    await intraday
    await expect(page.getByText("20-candle average")).toBeVisible()
    await expect(page.getByText("latest session")).toBeVisible()
    await page.getByRole("group", { name: "Chart range" }).getByRole("button", { name: "1Y" }).click()
    await page.getByText("50-day average").scrollIntoViewIfNeeded()
    await page.setViewportSize({ width: 390, height: 850 })
    await page.reload()
    await page.getByRole("button", { name: "Candles" }).click()
    await page.getByText("50-day average").scrollIntoViewIfNeeded()
    await expect(page.getByRole("group", { name: "Chart range" }).getByRole("button", { name: "5Y" })).toBeInViewport()
})

test("segments by quarter line up each segment across calls, oldest first", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "test@example.com" })))
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "local-test" } }))
    await page.route("**/api/v1/stocks/search?**", route => route.fulfill({ json: {
        stocks: [{ ticker: "DEMO.NS", name: "Demo Industries", price: "₹90", cap: "N/A", tracked: true }], total_count: 1,
    } }))
    await page.route("**/api/v1/market/segments/DEMO.NS", route => route.fulfill({ json: [
        { quarter: "Q2 FY27", filed_at: "2026-11-10T00:00:00", pdf_url: "https://example.com/q2.pdf",
            segments: [{ name: "Cables", revenue: "Rs 410 Cr", growth: "+18% YoY", margin: "" }, { name: "Wires", revenue: "Rs 90 Cr", growth: "", margin: "" }],
            kpis: [{ name: "Order book", value: "Rs 1,200 Cr", change: "" }] },
        { quarter: "Q1 FY27", filed_at: "2026-08-10T00:00:00", pdf_url: "https://example.com/q1.pdf",
            segments: [{ name: "cables ", revenue: "Rs 380 Cr", growth: "", margin: "" }], kpis: [] },
    ] }))
    await page.goto("/research/DEMO.NS")
    const segments = page.getByRole("region", { name: "DEMO segments by quarter" })
    await expect(segments.getByRole("columnheader")).toHaveText(["Segment", "Q1 FY27", "Q2 FY27"])
    await expect(segments.getByRole("row", { name: /Cables/ })).toContainText(/₹380 Cr.*₹410 Cr/)
    await expect(segments.getByRole("row", { name: /Wires/ }).getByRole("cell")).toHaveText(["–", "₹90 Cr"])
    await expect(page.getByRole("region", { name: "DEMO operating numbers by quarter" })).toContainText("₹1,200 Cr")
})

test("segments panel stays hidden with no stored calls", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "test@example.com" })))
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "local-test" } }))
    await page.route("**/api/v1/market/segments/DEMO.NS", route => route.fulfill({ json: [] }))
    await page.goto("/research/DEMO.NS")
    await expect(page.getByText("Price", { exact: false }).first()).toBeVisible()
    await expect(page.getByText("Segments by quarter")).toHaveCount(0)
})
