import { defineConfig, devices } from '@playwright/test'

const port = process.env.PORT ?? '3105'
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: { baseURL, trace: 'on-first-retry' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm start',
    url: `${baseURL}/api/_lontar/config`,
    // Never test against another app that happens to use the port.
    reuseExistingServer: false,
    timeout: 60_000,
    env: { PORT: port, LONTAR_URL: baseURL, PLAYWRIGHT: 'true' },
  },
})
