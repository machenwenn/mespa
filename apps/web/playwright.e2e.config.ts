import { defineConfig } from '@playwright/test'

const required = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} est requis pour E2E-02 ; aucune dépendance critique ne sera simulée`)
  return value
}

required('DATABASE_URL')
required('MESPA_PYTHON')
required('MESPA_SESSION_SECRET')
required('MESPA_E2E_USER_PASSWORD')

const profile = process.env.MESPA_E2E_PROFILE ?? 'MICRO'
if (!['MICRO', 'ATELIER'].includes(profile)) throw new Error('MESPA_E2E_PROFILE attend MICRO ou ATELIER')

export default defineConfig({
  testDir: './browser',
  testMatch: 'e2e-02.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: profile === 'ATELIER' ? 1_800_000 : 480_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['junit', { outputFile: process.env.MESPA_E2E_JUNIT_PATH ?? 'test-results/e2e-02.xml' }],
  ],
  use: {
    baseURL: `http://localhost:${process.env.MESPA_E2E_PORT ?? '53029'}`,
    headless: true,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    viewport: { width: 1600, height: 1000 },
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    screenshot: 'only-on-failure',
    trace: 'off',
    video: 'off',
  },
})
