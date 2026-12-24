import { expect, test } from "@playwright/test"

test("an app's sign-in survives logging in, then Allow returns to the app with a code", async ({ page }) => {
    await page.route("**/api/v1/**", route => route.fulfill({ status: 401, json: { detail: "Not authenticated" } }))
    await page.goto("/oauth/consent?request=req-123")
    await expect(page).toHaveURL(/\/login/)

    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/login", route => route.fulfill({ json: { access_token: "tok", token_type: "bearer" } }))
    await page.route("**/api/v1/users/me", route => route.fulfill({ json: { id: 1, email: "analyst@quantara.com" } }))
    let answered: unknown = null
    await page.route("**/api/v1/oauth/requests/req-123", route => {
        if (route.request().method() === "POST") {
            answered = route.request().postDataJSON()
            return route.fulfill({ json: { redirect: "https://claude.example/callback?code=abc&state=xyz" } })
        }
        return route.fulfill({ json: { app: "Claude", redirect_host: "claude.example" } })
    })
    await page.route("https://claude.example/**", route => route.fulfill({ contentType: "text/html", body: "<p>back in the app</p>" }))
    await page.locator("#email").fill("analyst@quantara.com")
    await page.locator("#password").fill("example-password")
    await page.locator('button[type="submit"]').click()

    await expect(page).toHaveURL(/\/oauth\/consent\?request=req-123$/)
    await expect(page.getByText("Allow Claude to read your account?")).toBeVisible()
    await expect(page.getByText("claude.example")).toBeVisible()
    await page.getByRole("button", { name: "Allow" }).click()
    await expect(page).toHaveURL("https://claude.example/callback?code=abc&state=xyz")
    expect(answered).toEqual({ approve: true })
})

test("an expired request says so", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("quantara_user", JSON.stringify({ id: 1, email: "t@example.com" })))
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "t" } }))
    await page.route("**/api/v1/oauth/requests/old", route => route.fulfill({ status: 404, json: { detail: "This sign-in request has expired. Start again from the app." } }))
    await page.goto("/oauth/consent?request=old")
    await expect(page.getByText("This sign-in request has expired")).toBeVisible()
    await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0)
})
