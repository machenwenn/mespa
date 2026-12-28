import { notFound, redirect } from 'next/navigation'

import {
  ErreurCommandePlanning,
  installationAMorcer,
  lireConsoleAdministration,
  lireDetailOFAdmin,
  lireNavigationUtilisateur,
  lireResourceAdministration,
  listerOFAdmin,
} from '@mespa/persistence'

import { AdministrationConsole } from '@/components/administration-console'
import { ResourceConsole } from '@/components/resource-console'
import { identifiantValide } from '@/lib/autorisation-page'
import { getPool } from '@/lib/db'
import { lireSessionServeur } from '@/lib/session-server'

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>
type ScopeKind = 'global' | 'site' | 'section' | 'resource'

function parameter(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function refuseAcces(error: unknown): never {
  if (error instanceof ErreurCommandePlanning && ['FORBIDDEN', 'NOT_FOUND', 'INVALID_CONTENT'].includes(error.code)) notFound()
  throw error
}

export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const pool = getPool()
  if (await installationAMorcer(pool)) redirect('/amorcage')
  const session = await lireSessionServeur()
  if (!session) redirect('/connexion')
  const query = await searchParams
  const entries = await lireNavigationUtilisateur(pool, session.userId)
  const adminEntries = entries.filter(entry => entry.permissions.includes('admin.organization.read'))
  if (adminEntries.length === 0) notFound()

  let sectionId = parameter(query.section)
  let siteId = parameter(query.site)
  let resourceId = parameter(query.resource)
  if (sectionId && !identifiantValide(sectionId)) notFound()
  if (siteId && !identifiantValide(siteId)) notFound()
  if (resourceId && !identifiantValide(resourceId)) notFound()
  const requestedScope = parameter(query.scope)
  if (requestedScope && !['global', 'site', 'section', 'resource'].includes(requestedScope)) notFound()
  const globalEntry = adminEntries.find(entry => entry.scope.kind === 'global')
  let scopeKind: ScopeKind
  if (requestedScope) {
    scopeKind = requestedScope as ScopeKind
  } else if (resourceId) {
    scopeKind = 'resource'
  } else if (siteId) {
    scopeKind = 'site'
  } else if (sectionId) {
    scopeKind = globalEntry ? 'global' : 'section'
  } else if (globalEntry) {
    scopeKind = 'global'
  } else {
    const first = adminEntries[0]!
    if (first.scope.kind === 'site') {
      scopeKind = 'site'
      siteId = first.scope.refId
    } else if (first.scope.kind === 'section') {
      scopeKind = 'section'
      sectionId = first.scope.refId
    } else if (first.scope.kind === 'resource') {
      scopeKind = 'resource'
      resourceId = first.scope.refId
    } else {
      notFound()
    }
  }
  if (scopeKind === 'site' && !siteId) notFound()
  if (scopeKind === 'section' && !sectionId) notFound()
  if (scopeKind === 'resource' && !resourceId) notFound()
  if (scopeKind === 'resource') {
    try {
      const data = await lireResourceAdministration(pool, { acteurId: session.userId, resourceId: resourceId! })
      return <ResourceConsole data={data} />
    } catch (error) {
      refuseAcces(error)
    }
  }

  let data: Awaited<ReturnType<typeof lireConsoleAdministration>>
  try {
    data = await lireConsoleAdministration(pool, {
      acteurId: session.userId,
      sectionId: scopeKind === 'section' ? sectionId : undefined,
      siteId: scopeKind === 'site' ? siteId : undefined,
    })
  } catch (error) {
    refuseAcces(error)
  }
  const activeSectionId = sectionId ?? data.sections[0]?.id
  if (sectionId && !data.sections.some(section => section.id === sectionId)) notFound()
  const canReadOrders = data.permissions.includes('work-order.read')
  const search = parameter(query.search)?.slice(0, 200)
  const cursor = parameter(query.cursor)
  const includeHistory = parameter(query.history) === 'true'
  const workOrderId = parameter(query.workOrder)
  if (workOrderId && !identifiantValide(workOrderId)) notFound()

  let orders: Awaited<ReturnType<typeof listerOFAdmin>> = { items: [], total: 0, nextCursor: null }
  if (activeSectionId && canReadOrders) {
    try {
      orders = await listerOFAdmin(pool, {
        acteurId: session.userId,
        sectionId: activeSectionId,
        search,
        cursor,
        includeHistory,
      })
    } catch (error) {
      refuseAcces(error)
    }
  }
  let detail: Awaited<ReturnType<typeof lireDetailOFAdmin>> | null = null
  if (workOrderId && canReadOrders) {
    try {
      detail = await lireDetailOFAdmin(pool, { acteurId: session.userId, workOrderId })
    } catch (error) {
      refuseAcces(error)
    }
  }

  return (
    <AdministrationConsole
      data={data}
      orders={orders}
      detail={detail}
      scopeKind={scopeKind}
      activeSectionId={activeSectionId}
      siteId={scopeKind === 'site' ? siteId : undefined}
      search={search}
      cursor={cursor}
      includeHistory={includeHistory}
      workOrderId={workOrderId}
    />
  )
}
