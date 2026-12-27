import { defineConfig, devices } from "@playwright/test"
import { fileURLToPath } from "node:url"
export default defineConfig({
    testDir: ".",
    testMatch: ["public-calculators.spec.mjs", "public-research.spec.mjs", "public-welcome.spec.mjs"],
    reporter: "list",
    use: { baseURL: "http://127.0.0.1:5180", ...devices["Desktop Chrome"], launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {} },
    webServer: { command: "pnpm exec vite preview --host 127.0.0.1 --port 5180 --strictPort", url: "http://127.0.0.1:5180/tools/calculators/", cwd: fileURLToPath(new URL("..", import.meta.url)), reuseExistingServer: false },
})
