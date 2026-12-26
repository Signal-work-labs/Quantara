import { test, expect } from "@playwright/test"
const base = "/tools/calculators/"
test("signed-out calculators are independent of the app and API, including on mobile", async ({ page }) => {
    const unexpected = []
    page.on("request", r => {
        const url = new URL(r.url())
        if (url.hostname !== "127.0.0.1" || /\/api\/|\/assets\//.test(url.pathname)) unexpected.push(r.url())
    })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.setViewportSize({width: 375, height: 812})
    await page.goto(base)
    for (const id of ["sip", "lumpsum", "cagr", "fd", "swp", "retirement"]) {
        await page.locator(`a[href="${base}${id}/"]`).first().click()
        await expect(page).toHaveURL(new RegExp(`${base}${id}/$`))
        await expect(page.locator("h1")).toBeVisible()
        await expect(page.locator("[data-results]")).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        await page.goto(base)
    }
    await page.goto(base + "sip/")
    await page.getByLabel("Monthly investment (₹)").fill("1000")
    await page.getByLabel("Expected return (% a year)").fill("0")
    await page.getByLabel("Years", {exact:true}).fill("1")
    await expect(page.locator("[data-results] dd").first()).toHaveText("₹12,000")
    await page.getByLabel("Years", {exact:true}).fill("1000000000")
    await expect(page.locator("[data-results]")).toBeHidden()
    await expect(page.getByRole("status")).toContainText("enter a number")
    await page.getByRole("button", {name:"Reset example"}).click()
    await expect(page.locator("[data-results]")).toBeVisible()
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ""])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
})
test("HTML contains the example without JavaScript", async ({browser}) => {
    const context = await browser.newContext({ javaScriptEnabled: false })
    try {
        const page = await context.newPage()
        await page.goto("http://127.0.0.1:5180" + base + "cagr/")
        await expect(page.getByRole("heading", {name:"CAGR calculator",exact:true})).toBeVisible()
        await expect(page.getByRole("heading", {name:"Worked example"})).toBeVisible()
        await expect(page.locator("[data-results]")).toBeVisible()
    } finally { await context.close() }
})

test("public plan CTA signs in before opening the private monthly plan", async ({page}) => {
    await page.route("**/api/v1/**", route => route.fulfill({status: 401, json: {detail: "Not authenticated"}}))
    await page.goto(base + "sip/")
    await page.getByLabel("Monthly investment (₹)").fill("12345")
    const plan = page.getByRole("link", {name: "Sign in to plan your investments"})
    await expect(plan).toHaveAttribute("href", "/plan")
    await plan.click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole("heading", {name: "Sign in"})).toBeVisible()
    await page.route("**/api/v1/**", route => route.fulfill({json: {}}))
    await page.route("**/api/v1/watchlist/**", route => route.fulfill({json: route.request().url().includes("alerts") ? {alerts: [], unread_count: 0} : {items: []}}))
    await page.route("**/api/v1/auth/login", route => route.fulfill({json: {access_token: "synthetic-token", token_type: "bearer"}}))
    await page.route("**/api/v1/users/me", route => route.fulfill({json: {id: 1, email: "analyst@quantara.com"}}))
    await page.route("**/api/v1/portfolio/action-plan**", route => route.fulfill({json: {monthly: 10000, basis: "example", steps: [], goals: [], review_count: 0}}))
    await page.locator("#email").fill("analyst@quantara.com")
    await page.locator("#password").fill("example-password")
    await page.locator('button[type="submit"]').click()
    await expect(page).toHaveURL(/\/plan$/)
    await expect(page.getByRole("heading", {name: "Monthly plan"})).toBeVisible()
    await expect(page.getByLabel("Investing this month (₹)")).toHaveValue("")
})
