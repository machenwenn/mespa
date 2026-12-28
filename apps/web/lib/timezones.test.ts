import { describe, expect, it } from 'vitest'

import { scopeTimezone, sectionTimezone, siteTimezone } from './timezones'

const sites = [
  { id: 'site-paris', timezone: 'Europe/Paris' },
  { id: 'site-new-york', timezone: 'America/New_York' },
]
const sections = [
  { id: 'section-paris', siteId: 'site-paris' },
  { id: 'section-new-york', siteId: 'site-new-york' },
]
const resources = [{ id: 'resource-new-york', sectionId: 'section-new-york' }]

describe('fuseaux de la console multi-sites', () => {
  it('utilise le site de chaque entité et UTC pour le global ou une référence inconnue', () => {
    expect(siteTimezone(sites, 'site-new-york')).toBe('America/New_York')
    expect(sectionTimezone(sites, sections, 'section-new-york')).toBe('America/New_York')
    expect(scopeTimezone(sites, sections, resources, 'site:site-new-york')).toBe('America/New_York')
    expect(scopeTimezone(sites, sections, resources, 'section:section-new-york')).toBe('America/New_York')
    expect(scopeTimezone(sites, sections, resources, 'resource:resource-new-york')).toBe('America/New_York')
    expect(scopeTimezone(sites, sections, resources, 'global:local')).toBe('UTC')
    expect(scopeTimezone(sites, sections, resources, 'section:inconnue')).toBe('UTC')
  })
})
