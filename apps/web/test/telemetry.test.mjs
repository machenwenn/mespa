import { expect, it } from 'vitest'

import { nextEnvironment } from '../next.mjs'

it('REC-02 · télémétrie Next désactivée avant le démarrage par défaut', () => {
  const environment = nextEnvironment({ PATH: '/usr/bin' })
  expect(environment.NEXT_TELEMETRY_DISABLED).toBe('1')
  expect(environment.PATH).toBe('/usr/bin')
  expect(nextEnvironment({ NEXT_TELEMETRY_DISABLED: '' }).NEXT_TELEMETRY_DISABLED).toBe('1')
  expect(nextEnvironment({ NEXT_TELEMETRY_DISABLED: '0' }).NEXT_TELEMETRY_DISABLED).toBe('0')
})
