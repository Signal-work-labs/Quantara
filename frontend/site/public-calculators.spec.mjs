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
