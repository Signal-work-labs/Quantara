import { test, expect } from "@playwright/test"
const base="/tools/research/"
test("three research tools work signed-out on mobile; no input, API or storage transmission",async({page})=>{
    const unexpected=[],errors=[]
    page.on("request",r=>{const u=new URL(r.url());if(u.hostname!=="127.0.0.1"||/\/api\/|\/assets\//.test(u.pathname))unexpected.push(r.url())})
    page.on("pageerror",e=>errors.push(e.message))
    await page.setViewportSize({width:375,height:812})
    await page.goto(base)
    for(const id of ["stock-checklist","fund-comparison","portfolio-diversification"]){
        await page.locator(`a[href="${base}${id}/"]`).first().click()
        await expect(page.locator("[data-research-results]")).toBeVisible()
        await expect(page.getByText("Fictional example · not live market data")).toBeVisible()
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
        await page.getByRole("checkbox").first().check()
        await expect(page.locator("[data-check-progress]")).toContainText("1 of")
        await page.getByRole("button",{name:"Reset example and checklist"}).click()
        await expect(page.locator("[data-check-progress]")).toContainText("0 of")
        await page.goto(base)
    }
    await page.goto(base+"stock-checklist/")
    await page.getByLabel("Latest annual net profit (₹ crore)").fill("-100")
    await expect(page.locator("[data-research-results]")).toContainText("Not meaningful")
    await page.getByLabel("Previous annual revenue (₹ crore)").fill("0")
    await expect(page.locator("[data-research-results]")).toBeHidden()
    await expect(page.locator("[data-research-error]")).toBeVisible()
    await page.getByRole("button",{name:"Reset example and checklist"}).click()
    await expect(page.locator("[data-research-results]")).toBeVisible()
    await page.goto(base+"portfolio-diversification/")
    await page.getByLabel("Equity and equity funds (₹)").fill("0")
    await expect(page.locator("[data-research-results] dd").first()).toHaveText("₹4,00,000")
    await expect(page.locator("[data-research-results] dd").nth(1)).toHaveText("62.50%")
    expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie])).toEqual([0,0,""])
    expect(unexpected).toEqual([]);expect(errors).toEqual([])
})
test("sources, formula and example visible without JavaScript",async({browser})=>{
    const context=await browser.newContext({javaScriptEnabled:false})
    try {
        const page=await context.newPage()
        await page.goto("http://127.0.0.1:5180"+base+"fund-comparison/")
        await expect(page.getByRole("heading",{name:"Indian mutual fund comparison worksheet"})).toBeVisible()
        await expect(page.getByRole("heading",{name:"Worked example"})).toBeVisible()
        await expect(page.getByRole("link",{name:"AMFI – total expense ratio"})).toBeVisible()
        await expect(page.locator("[data-research-results]")).toBeVisible()
    } finally {await context.close()}
})
