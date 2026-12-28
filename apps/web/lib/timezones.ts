interface SiteTimezone {
  id: string
  timezone: string
}

interface SectionTimezone {
  id: string
  siteId: string
}

interface ResourceTimezone {
  id: string
  sectionId: string
}

export function siteTimezone(sites: SiteTimezone[], siteId: string): string {
  return sites.find(site => site.id === siteId)?.timezone ?? 'UTC'
}

export function sectionTimezone(sites: SiteTimezone[], sections: SectionTimezone[], sectionId?: string): string {
  const section = sections.find(candidate => candidate.id === sectionId)
  return section ? siteTimezone(sites, section.siteId) : 'UTC'
}

export function scopeTimezone(
  sites: SiteTimezone[],
  sections: SectionTimezone[],
  resources: ResourceTimezone[],
  scope: string,
): string {
  const [kind, refId] = scope.split(':')
  if (kind === 'site' && refId) return siteTimezone(sites, refId)
  if (kind === 'section' && refId) return sectionTimezone(sites, sections, refId)
  if (kind === 'resource' && refId) {
    return sectionTimezone(sites, sections, resources.find(resource => resource.id === refId)?.sectionId)
  }
  return 'UTC'
}
