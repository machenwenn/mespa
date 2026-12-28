import { defineConfig } from '@playwright/test'

const databaseUrl = process.env.DATABASE_URL
const sessionSecret = process.env.MESPA_SESSION_SECRET
if (!databaseUrl || !sessionSecret || sessionSecret.length < 32) {
  throw new Error('DATABASE_URL et MESPA_SESSION_SECRET (32 caractères minimum) sont requis pour le test navigateur')
}

export default defineConfig({
  testDir: './browser',
  fullyParallel: false,
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:53026',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    screenshot: 'only-on-failure',
  },
})
