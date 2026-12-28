import { defineConfig } from '@playwright/test'

// Recordings against a running site (SITE=https://…, never committed); no local server
export default defineConfig({
    testDir: '.',
    outputDir: './out',
    retries: 0,
    workers: 1,
    reporter: 'line',
    use: { actionTimeout: 10_000, navigationTimeout: 30_000, viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, video: { mode: 'on', size: { width: 1920, height: 1080 } } },
})
