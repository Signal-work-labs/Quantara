import { expect, test } from "@playwright/test"

const profile = { id: 1, email: "tester@example.com" }

test.beforeEach(async ({ page }) => {
    await page.addInitScript(p => localStorage.setItem("quantara_user", JSON.stringify(p)), profile)
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "test-email" } }))
})

test("settings turns email alerts on and off", async ({ page }) => {
    let on = false
    const sent: boolean[] = []
    await page.route("**/api/v1/users/me", route => route.fulfill({ json: { ...profile, email_alerts: on, email_available: true } }))
    await page.route("**/api/v1/users/email-alerts", route => {
        on = route.request().postDataJSON().enabled
        sent.push(on)
        return route.fulfill({ json: { email_alerts: on } })
    })
    await page.goto("/settings")
    const toggle = page.getByRole("switch", { name: /Send alerts and digests by email/ })
    await expect(toggle).not.toBeChecked()
    await expect(page.getByText(/sent to tester@example.com/)).toBeVisible()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    expect(sent).toEqual([true, false])
})

test("settings explains when the server can't send email", async ({ page }) => {
    await page.route("**/api/v1/users/me", route => route.fulfill({ json: { ...profile, email_alerts: false, email_available: false } }))
    await page.goto("/settings")
    await expect(page.getByRole("switch", { name: /Send alerts and digests by email/ })).toBeDisabled()
    await expect(page.getByText("This server can't send email yet", { exact: false })).toBeVisible()
})
