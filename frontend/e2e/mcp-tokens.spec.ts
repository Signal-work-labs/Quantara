import { expect, test } from "@playwright/test"

const profile = { id: 1, email: "tester@example.com" }

test("settings creates an MCP token, shows it once, and deletes it", async ({ page }) => {
    await page.addInitScript(p => localStorage.setItem("quantara_user", JSON.stringify(p)), profile)
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "test-mcp" } }))
    let tokens: object[] = []
    const posted: object[] = []
    await page.route("**/api/v1/mcp/tokens", route => {
        if (route.request().method() === "POST") {
            posted.push(route.request().postDataJSON())
            const row = { id: 7, name: "Claude", prefix: "qt_abcdefg", created_at: "2026-12-24T08:00:00", last_used_at: null }
            tokens = [row]
            return route.fulfill({ status: 201, json: { ...row, token: "qt_abcdefg-example-token" } })
        }
        return route.fulfill({ json: tokens })
    })
    await page.route("**/api/v1/mcp/tokens/7", route => { tokens = []; return route.fulfill({ status: 204 }) })

    await page.goto("/settings")
    await page.getByRole("button", { name: "Create a token" }).click()
    await page.getByLabel("Current password").fill("my-password")
    await page.getByRole("button", { name: "Create", exact: true }).click()

    await expect(page.getByText("Copy this token now")).toBeVisible()
    await expect(page.getByText(/claude mcp add --transport http quantara .*\/api\/v1\/mcp --header "Authorization: Bearer qt_abcdefg-example-token"/)).toBeVisible()
    expect(posted).toEqual([{ name: "Claude", password: "my-password", code: "" }])
    await expect(page.getByText("never used")).toBeVisible()

    await page.getByRole("button", { name: "Delete Claude" }).click()
    await expect(page.getByText("never used")).toHaveCount(0)
})
