import { expect, test } from "@playwright/test"

const stamp = "2026-12-31T10:00:00"
type Row = { id: number; ticker: string | null; created_at: string; updated_at: string; title: string; decision: string; review_on: string | null; version: number; revisions: Record<string, unknown>[] }

for (const width of [390, 768, 1024, 1440]) {
    test(`research decisions and immutable reviews at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "journal@example.test" })))
        await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
        await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "synthetic-token" } }))
        await page.route("**/api/v1/watchlist/**", route => route.fulfill({ json: route.request().url().includes("alerts") ? { alerts: [], unread_count: 0 } : { items: [] } }))
        let row: Row | null = null
        await page.route("**/api/v1/journal/**", async route => {
            const method = route.request().method()
            const url = new URL(route.request().url())
            expect(route.request().headers()["authorization"]).toBe("Bearer synthetic-token")
            if (method === "GET" && url.pathname.endsWith("/journal/")) {
                if (!row) return route.fulfill({ json: [] })
                const { revisions, ...summary } = row
                expect(revisions.length).toBe(row.version)
                return route.fulfill({ json: [summary] })
            }
            if (method === "GET") return route.fulfill({ status: row ? 200 : 404, json: row ?? { detail: "Entry not found" } })
            if (method === "POST" && url.pathname.endsWith("/journal/")) {
                const { ticker, ...body } = route.request().postDataJSON()
                expect(ticker).toBe("TEST.NS")
                expect(body.evidence_as_of).toBe("2026-12-30")
                row = { id: 1, ticker, created_at: stamp, updated_at: stamp, title: body.title, decision: body.decision,
                    review_on: body.review_on, version: 1, revisions: [{ ...body, version: 1, recorded_at: stamp, reason: "" }] }
                return route.fulfill({ status: 201, json: row })
            }
            if (method === "POST" && row) {
                const { expected_version, reason, ...body } = route.request().postDataJSON()
                expect(expected_version).toBe(1)
                expect(reason).toBe("New fictional quarterly report")
                row = { ...row, title: body.title, decision: body.decision, review_on: body.review_on, version: 2,
                    revisions: [...row.revisions, { ...body, version: 2, recorded_at: stamp, reason }] }
                return route.fulfill({ json: row })
            }
            if (method === "DELETE") {
                expect(url.searchParams.get("expected_version")).toBe("2")
                row = null
                return route.fulfill({ status: 204, body: "" })
            }
            return route.fulfill({ status: 400, json: { detail: "Unexpected fixture operation" } })
        })

        await page.goto("/journal?new=1&ticker=TEST.NS")
        await expect(page.getByLabel("Stock symbol (optional)")).toHaveValue("TEST.NS")
        await page.getByLabel("Research title").fill("Fictional business review")
        await page.getByLabel("My thesis").fill("Original hypothesis")
        await page.getByRole("combobox", { name: "My decision", exact: true }).selectOption("watching")
        await page.getByLabel("Evidence and valuation notes (optional)").fill("Synthetic filing: revenue 100")
        await page.getByLabel("Evidence as of").fill("2026-12-30")
        await page.getByLabel("Risks and assumptions").fill("Risk: hypothetical competition")
        await page.getByLabel("Review on (optional)").fill("2026-12-30")
        await page.getByRole("button", { name: "Save decision" }).click()
        await expect(page).toHaveURL(/\/journal\/1$/)
        await expect(page.getByText("Original hypothesis", { exact: true })).toBeVisible()
        await expect(page.getByRole("button", { name: "Record a review" })).toBeVisible()
        await page.getByRole("button", { name: "Record a review" }).click()
        await expect(page.getByLabel("My thesis")).toHaveValue("Original hypothesis")
        await page.getByLabel("My thesis").fill("Updated hypothesis")
        await page.getByLabel("What changed and why?").fill("New fictional quarterly report")
        await page.getByRole("button", { name: "Save new snapshot" }).click()
        await expect(page.getByRole("heading", { name: "Original thesis" })).toBeVisible()
        await expect(page.getByRole("heading", { name: "Latest review" })).toBeVisible()
        await expect(page.getByText("Original hypothesis", { exact: true })).toBeVisible()
        await expect(page.getByText("Updated hypothesis", { exact: true })).toBeVisible()
        await page.reload()
        await expect(page.getByText("Updated hypothesis", { exact: true })).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        await page.getByRole("button", { name: "Delete entry" }).click()
        await page.getByRole("button", { name: "Confirm deletion" }).click()
        await expect(page).toHaveURL(/\/journal$/)
        await expect(page.getByText("No decisions recorded yet.")).toBeVisible()
    })
}

test("create a journal from a stock's research page", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "1", email: "journal@example.test" })))
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "synthetic-token" } }))
    await page.route("**/api/v1/watchlist/**", route => route.fulfill({ json: route.request().url().includes("alerts") ? { alerts: [], unread_count: 0 } : { items: [] } }))
    await page.route("**/api/v1/stocks/resolve**", route => route.fulfill({ json: { ticker: "TEST.NS" } }))
    await page.route("**/api/v1/journal/**", route => route.fulfill({ json: [] }))
    await page.goto("/research/TEST.NS")
    await page.getByRole("link", { name: "Record research" }).click()
    await expect(page).toHaveURL(/\/journal\?new=1&ticker=TEST.NS/)
    await expect(page.getByLabel("Stock symbol (optional)")).toHaveValue("TEST.NS")
})

test("the journal is a protected route and the shared demo has no notes", async ({ page }) => {
    let journalRequests = 0
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/journal/**", route => { journalRequests++; return route.fulfill({ status: 403, json: {} }) })
    await page.goto("/journal/1")
    await expect(page).toHaveURL(/\/login$/)
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: "9", email: "shared-demo@example.test", is_demo: true })))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "synthetic-demo-token" } }))
    await page.goto("/journal")
    await expect(page.getByText("The shared demo does not store personal notes.", { exact: false })).toBeVisible()
    expect(journalRequests).toBe(0)
})
