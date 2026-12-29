import { test, expect } from "@playwright/test"

test("welcome is concise, responsive and independent of private app data", async ({ page }) => {
    const unexpected = []
    const errors = []
    page.on("request", request => {
        const url = new URL(request.url())
        if (url.hostname !== "127.0.0.1" || /\/api\/|\/assets\//.test(url.pathname)) unexpected.push(request.url())
    })
    page.on("pageerror", error => errors.push(error.message))
    for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({colorScheme})
        for (const width of [320, 390, 768, 1440]) {
            await page.setViewportSize({width, height: 900})
            await page.goto("/welcome/")
            await expect(page.getByRole("heading", {level:1})).toHaveText("Understand what you invest in.")
            await expect(page.locator(".home-actions a[href='/login']")).toBeVisible()
            await expect(page.locator(".home-actions a[href='/request-access']")).toBeVisible()
            await expect(page.locator("video")).toHaveCount(2)  // the 1-minute tour and the full walkthrough
            await expect(page.locator("video:not([preload='none']), video[autoplay]")).toHaveCount(0)
            await expect(page.getByText("Sample data", {exact:false})).toBeVisible()
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            expect(await page.locator("main").innerText().then(text => text.trim().split(/\s+/).length)).toBeLessThanOrEqual(185)
        }
    }
    await page.getByRole("link", {name:"Explore free tools"}).click()
    await expect(page.getByRole("heading", {name:"Start without an account."})).toBeVisible()
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ""])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
})

test("all indexed public pages remain reachable through the three hubs without JavaScript", async ({ browser }) => {
    const context = await browser.newContext({javaScriptEnabled: false})
    try {
        const page = await context.newPage()
        const response = await page.request.get("http://127.0.0.1:5180/sitemap.xml")
        expect(response.ok()).toBe(true)
        const publicPaths = new Set([...((await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g))].map(([, url]) => new URL(url).pathname))
        expect(publicPaths.size).toBeGreaterThanOrEqual(22)
        await page.goto("http://127.0.0.1:5180/welcome/")
        const reachable = new Set(["/welcome/"])
        const links = async () => page.locator("main a[href]").evaluateAll(elements => elements.map(a => new URL(a.href).pathname))
        for (const path of await links()) if (publicPaths.has(path)) reachable.add(path)
        for (const hub of ["/tools/calculators/", "/tools/research/", "/learn/"]) {
            expect(reachable.has(hub)).toBe(true)
            await page.goto("http://127.0.0.1:5180" + hub)
            await expect(page.locator("h1")).toBeVisible()
            for (const path of await links()) if (publicPaths.has(path)) reachable.add(path)
        }
        expect([...publicPaths].filter(path => !reachable.has(path))).toEqual([])
    } finally { await context.close() }
})

test("landing illustrations are decorative and motion respects reduced-motion preferences", async ({page}) => {
    for (const reducedMotion of ["no-preference", "reduce"]) {
        await page.emulateMedia({reducedMotion})
        await page.goto("/welcome/")
        await expect(page.locator(".home-art")).toHaveCount(3)
        expect(await page.locator(".home-art").evaluateAll(art => art.every(svg =>
            svg.getAttribute("aria-hidden") === "true" && svg.getAttribute("focusable") === "false"
        ))).toBe(true)
        const frame = page.locator(".home-demo-frame")
        const animation = await frame.evaluate(el => getComputedStyle(el).animationName)
        expect(animation).toBe(reducedMotion === "reduce" ? "none" : "home-preview-reveal")
        if (reducedMotion === "no-preference") {
            expect(await frame.evaluate(el => getComputedStyle(el).animationIterationCount)).toBe("1")
        }
        const titleAnimation = await page.locator(".home-title-accent").evaluate(el => getComputedStyle(el).animationName)
        expect(titleAnimation).toBe(reducedMotion === "reduce" ? "none" : "home-accent-settle")
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior))
            .toBe(reducedMotion === "reduce" ? "auto" : "smooth")
        const cases = [
            ["home-calculators", "matrix(1, 0, 0, 1, 0, -3)"],
            ["home-research", "matrix(1, 0, 0, 1, 3, 0)"],
            ["home-learn", "matrix(1, 0, 0, 1, 0, 3)"],
        ]
        for (const [id, expectedMotion] of cases) {
            const section = page.locator(`section[aria-labelledby="${id}"]`)
            const link = section.locator("h3 a")
            await link.focus()
            await expect(link).toBeFocused()
            await expect.poll(() => link.locator("svg").evaluate(el => getComputedStyle(el).transform))
                .toBe(reducedMotion === "reduce" ? "none" : "matrix(1, 0, 0, 1, 3, 0)")
            await expect.poll(() => section.locator(".art-detail").evaluate(el => getComputedStyle(el).transform))
                .toBe(reducedMotion === "reduce" ? "none" : expectedMotion)
        }
        await page.getByRole("link", {name:"Explore free tools"}).click()
        await expect(page).toHaveURL(/#free-tools$/)
    }
})

test("scroll-led product graphics reveal with scrolling and remain visible without motion", async ({page}) => {
    await page.setViewportSize({width:390,height:844})
    for (const reducedMotion of ["no-preference", "reduce"]) {
        await page.emulateMedia({reducedMotion})
        await page.goto("/welcome/")
        await expect(page.locator(".story-chapter")).toHaveCount(3)
        const frames = await page.locator(".story-frame").all()
        const supported = await page.evaluate(() => CSS.supports("animation-timeline", "view()"))
        for (const frame of frames) {
            const animated = reducedMotion === "no-preference" && supported
            expect(await frame.evaluate(el => getComputedStyle(el).animationName))
                .toBe(animated ? "story-screen-reveal" : "none")
            await frame.evaluate(el => {
                const top = el.getBoundingClientRect().top + window.scrollY
                window.scrollTo({top: top - innerHeight + 6, behavior:"instant"})
            })
            if (animated) {
                await expect.poll(() => frame.evaluate(el => Number(getComputedStyle(el).opacity))).toBeLessThan(.9)
            } else {
                expect(await frame.evaluate(el => Number(getComputedStyle(el).opacity))).toBe(1)
            }
            await frame.evaluate(el => {
                const top = el.getBoundingClientRect().top + window.scrollY
                window.scrollTo({top: top - 80, behavior:"instant"})
            })
            await expect.poll(() => frame.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(.98)
            const img = frame.locator("img")
            await img.evaluate(async el => { await el.decode() })
            expect(await img.evaluate(el => el.naturalWidth > 0)).toBe(true)
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        }
        await expect(page.getByRole("link",{name:"Enlarge fictional portfolio example"}))
            .toHaveAttribute("href","/site/media/quantara-portfolio-example.jpg")
    }
})

test("share image is a public decodable asset and schema matches visible public content", async ({ browser }) => {
    const context = await browser.newContext({javaScriptEnabled: false})
    try {
        const page = await context.newPage()
        const unexpected = []
        page.on("request", request => {
            if (new URL(request.url()).hostname !== "127.0.0.1") unexpected.push(request.url())
        })
        await page.goto("/welcome/")
        const imageUrl = new URL(await page.locator('meta[property="og:image"]').getAttribute("content"))
        expect(imageUrl.pathname).toBe("/site/media/quantara-share.jpg")
        await expect(page).toHaveTitle("Quantara by Signalwork Labs | Stock and Fund Research")
        const json = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent())
        expect(json["@graph"].find(node => node["@type"] === "WebPage").url).toBe(await page.locator('link[rel="canonical"]').getAttribute("href"))
        const response = await page.goto(imageUrl.pathname)
        expect(response.ok()).toBe(true)
        expect(response.headers()["content-type"]).toContain("image/jpeg")
        await expect.poll(() => page.locator("img").evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([1200, 630])
        expect(unexpected).toEqual([])
    } finally { await context.close() }
})
