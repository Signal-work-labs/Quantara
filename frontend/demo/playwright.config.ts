import { defineConfig } from '@playwright/test'
import base from '../playwright.config'

// The walkthrough video for /welcome/: desktop size, recorded; not part of the e2e suite
export default defineConfig({
    ...base,
    testDir: '.',
    outputDir: './out',
    retries: 0,
    webServer: { ...base.webServer, cwd: '..' } as typeof base.webServer,
    projects: [{ name: 'demo', use: { ...base.use, viewport: { width: 1280, height: 720 }, video: { mode: 'on', size: { width: 1280, height: 720 } } } }],
})
