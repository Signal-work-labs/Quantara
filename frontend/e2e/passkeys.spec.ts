import { expect, test } from "@playwright/test"

const encode = (s: string) => Buffer.from(s).toString("base64url")
const profile = { id: 1, email: "tester@example.com" }

test("mobile account enrolls a platform passkey and uses it after the password", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("WebAuthn.enable")
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: { protocol: "ctap2", transport: "internal", hasResidentKey: true,
            hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })
    await page.addInitScript(profile => {
        if (!sessionStorage.getItem("seeded")) {
            localStorage.setItem("quantara_user", JSON.stringify(profile))
            sessionStorage.setItem("seeded", "1")
        }
    }, profile)
    let keyId = ""
    let selectedPasskey = false
    await page.route("**/api/v1/**", route => route.fulfill({ json: {} }))
    await page.route("**/api/v1/auth/refresh", route => route.fulfill({ json: { access_token: "test-account" } }))
    await page.route("**/api/v1/users/me", route => route.fulfill({ json: { ...profile, two_factor_enabled: true, recovery_codes_left: 5 } }))
    await page.route("**/api/v1/auth/passkeys", route => route.fulfill({
        json: { available: true, two_factor_enabled: true,
            keys: keyId ? [{ id: keyId, label: "My phone", created_at: "2026-12-15" }] : [] },
    }))
    await page.route("**/api/v1/auth/passkeys/register/options", route => route.fulfill({ json: {
        ceremony: "registration",
        options: {
            challenge: encode("enroll-test-quantara"), rp: { id: "localhost", name: "Quantara" },
            user: { id: encode("tester"), name: profile.email, displayName: "Tester" },
            pubKeyCredParams: [{ alg: -7, type: "public-key" }], attestation: "none",
            authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" },
        },
    } }))
    await page.route("**/api/v1/auth/passkeys/register/verify", async route => {
        const body = route.request().postDataJSON()
        expect(body.ceremony).toBe("registration")
        expect(body.credential.response.attestationObject).toBeTruthy()
        keyId = body.credential.id
        await route.fulfill({ status: 204 })
    })
    await page.route("**/api/v1/auth/login", route => route.fulfill({ status: 401, json: { detail: "two_factor_required" } }))
    await page.route("**/api/v1/auth/passkeys/login/options", route => route.fulfill({ json: {
        ceremony: "sign-in", options: {
            challenge: encode("login-test-quantara"), rpId: "localhost", userVerification: "required",
            allowCredentials: [{ id: keyId, type: "public-key", transports: ["internal"] }],
        },
    } }))
    await page.route("**/api/v1/auth/passkeys/login/verify", async route => {
        const body = route.request().postDataJSON()
        expect(body.credential.id).toBe(keyId)
        expect(body.credential.response.signature).toBeTruthy()
        selectedPasskey = true
        await route.fulfill({ json: { access_token: "test-passkey" } })
    })

    await page.goto("/account")
    await page.getByRole("button", { name: "Add a passkey" }).click()
    await page.getByLabel("Device name").fill("My phone")
    await page.locator("#passkey-password").fill("test-password")
    await page.getByLabel("Authenticator code", { exact: true }).fill("123456")
    await page.getByRole("button", { name: "Verify and add" }).click()
    await expect(page.getByText("Passkey added.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Remove My phone" })).toBeVisible()

    await page.evaluate(() => localStorage.removeItem("quantara_user"))
    await page.goto("/login")
    await page.getByLabel("Email").fill(profile.email)
    await page.locator("#password").fill("test-password")
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(page.getByLabel("Two-factor code")).toBeVisible()
    await page.getByRole("button", { name: "Use a device passkey" }).click()
    await expect.poll(() => selectedPasskey).toBe(true)
})
