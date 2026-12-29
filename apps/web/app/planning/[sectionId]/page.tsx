import { IsoTimestamp } from '@mespa/contracts'
import { notFound, redirect } from 'next/navigation'

import { PlanningGantt } from '@/components/planning-gantt'
import { identifiantValide, exigerPermissionPage } from '@/lib/autorisation-page'
import { lireSessionServeur } from '@/lib/session-server'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ sectionId: string }>
  searchParams: Promise<{ from?: string; to?: string }>
}

export default async function PageGantt({ params, searchParams }: PageProps) {
  const { sectionId } = await params
  const { from, to } = await searchParams
  if (!identifiantValide(sectionId)) notFound()
  const session = await lireSessionServeur()
  if (!session) redirect('/connexion')
  if (!await exigerPermissionPage(session.userId, 'planning.read', { kind: 'section', refId: sectionId })) notFound()
  return (
    <main className="wide planning-main">
      <PlanningGantt
        sectionId={sectionId}
        initialFrom={from && IsoTimestamp.safeParse(from).success ? from : undefined}
        initialTo={to && IsoTimestamp.safeParse(to).success ? to : undefined}
      />
    </main>
  )
}
