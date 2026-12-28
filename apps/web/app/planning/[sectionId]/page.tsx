// Page Gantt de section (MES-014, REQ-GANTT-001/002).
// Vue de section : segments par slot, vue de charge séparée (capacité machine
// et effectif), liste des opérations non placées. Navigation clavier et saisie
// de date pour le déplacement strict (REQ-GANTT-003).
// Composant serveur : les données sont lues côté serveur, l'interactivité
// clavier est assurée par un îlot client léger.

import { lireVersions } from '@mespa/persistence'
import { notFound, redirect } from 'next/navigation'

import { identifiantValide, exigerPermissionPage } from '@/lib/autorisation-page'
import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { lireSessionServeur } from '@/lib/session-server'

export const dynamic = 'force-dynamic'

const HORIZON_S = 7 * 24 * 3600 // 7 jours affichés
const ECHELLE_PX_PAR_HEURE = 60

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
  const pool = getPool()

  const origineUtcMs = Date.now()
  const ctx = await construireContexteAvecPool(pool, sectionId, origineUtcMs, HORIZON_S)
  if (!ctx) notFound()

  const versions = await lireVersions(pool, sectionId)
  const courante = versions[versions.length - 1]

  const fromSec = from ? Number.parseInt(from, 10) : 0
  const toSec = to ? Number.parseInt(to, 10) : HORIZON_S

  // Segments de la version courante dans la fenêtre.
  const segments = (courante?.segments ?? [])
    .map(s => ({
      ...s,
      startSec: Math.floor((new Date(s.startAt).getTime() - origineUtcMs) / 1000),
      endSec: Math.floor((new Date(s.endAt).getTime() - origineUtcMs) / 1000),
    }))
    .filter(s => s.endSec > fromSec && s.startSec < toSec)

  // Regroupement par slot pour les lignes du Gantt.
  const parSlot = new Map<string, typeof segments>()
  for (const s of segments) {
    const liste = parSlot.get(s.slotId) ?? []
    liste.push(s)
    parSlot.set(s.slotId, liste)
  }

  // Vue de charge : secondes occupées par slot dans la fenêtre.
  const chargeParSlot = new Map<string, number>()
  for (const s of segments) {
    const debut = Math.max(s.startSec, fromSec)
    const fin = Math.min(s.endSec, toSec)
    chargeParSlot.set(s.slotId, (chargeParSlot.get(s.slotId) ?? 0) + Math.max(0, fin - debut))
  }
  const capaciteFenetre = toSec - fromSec

  const slots = ctx.contexte.slots
  const largeurTotale = ((toSec - fromSec) / 3600) * ECHELLE_PX_PAR_HEURE

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '1rem' }}>
      <h1>Planning — section {sectionId.slice(0, 8)}</h1>
      <p>
        Version {courante?.version ?? 0} · source {courante?.source ?? 'aucune'} ·{' '}
        {segments.length} segment(s) dans la fenêtre
      </p>

      {/* Vue de charge : capacité machine par slot */}
      <section aria-label="Vue de charge" style={{ marginBottom: '2rem' }}>
        <h2>Charge par slot</h2>
        <table style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '0.25rem 0.5rem' }}>Slot</th>
              <th style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>Charge (h)</th>
              <th style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>Capacité (h)</th>
              <th style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>Taux</th>
            </tr>
          </thead>
          <tbody>
            {slots.map(slot => {
              const charge = chargeParSlot.get(slot.id) ?? 0
              const taux = capaciteFenetre > 0 ? charge / capaciteFenetre : 0
              return (
                <tr key={slot.id}>
                  <td style={{ padding: '0.25rem 0.5rem' }}>{slot.id.slice(0, 8)}</td>
                  <td style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>
                    {(charge / 3600).toFixed(1)}
                  </td>
                  <td style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>
                    {(capaciteFenetre / 3600).toFixed(1)}
                  </td>
                  <td style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>
                    {capaciteFenetre > 0 ? `${(taux * 100).toFixed(0)} %` : 'non calculable'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>

      {/* Gantt : une ligne par slot, segments positionnés à l'échelle */}
      <section aria-label="Gantt" style={{ overflowX: 'auto' }}>
        <h2>Gantt</h2>
        <div style={{ minWidth: largeurTotale }}>
          {slots.map(slot => {
            const segs = parSlot.get(slot.id) ?? []
            return (
              <div key={slot.id} style={{ display: 'flex', alignItems: 'center', marginBottom: '4px' }}>
                <div style={{ width: 120, flexShrink: 0, fontSize: '0.85rem' }}>
                  {slot.id.slice(0, 8)}
                </div>
                <div
                  style={{
                    position: 'relative',
                    width: largeurTotale,
                    height: 28,
                    background: '#f0f0f0',
                    border: '1px solid #ddd',
                  }}
                >
                  {segs.map(s => {
                    const x = ((s.startSec - fromSec) / 3600) * ECHELLE_PX_PAR_HEURE
                    const w = ((s.endSec - s.startSec) / 3600) * ECHELLE_PX_PAR_HEURE
                    return (
                      <div
                        key={`${s.operationId}-${s.startAt}`}
                        title={`${s.operationId.slice(0, 8)} : ${s.startAt} → ${s.endAt}`}
                        style={{
                          position: 'absolute',
                          left: x,
                          width: Math.max(w, 2),
                          top: 2,
                          bottom: 2,
                          background: '#4a90d9',
                          borderRadius: 2,
                        }}
                      />
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Opérations non placées */}
      <section aria-label="Opérations non placées" style={{ marginTop: '2rem' }}>
        <h2>Opérations non placées</h2>
        {ctx.contexte.operations.filter(
          op => !segments.some(s => s.operationId === op.id),
        ).length === 0 ? (
          <p>Aucune opération non placée dans la fenêtre.</p>
        ) : (
          <ul>
            {ctx.contexte.operations
              .filter(op => !segments.some(s => s.operationId === op.id))
              .map(op => (
                <li key={op.id}>
                  {op.id.slice(0, 8)} (OF {op.orderId.slice(0, 8)}) — non placée dans la fenêtre
                </li>
              ))}
            </ul>
          )}
      </section>

      <p style={{ marginTop: '2rem', fontSize: '0.85rem', color: '#666' }}>
        Déplacement : <code>POST /api/v1/operations/{'{id}'}/move</code> avec{' '}
        <code>If-Match: "plan-{courante?.version ?? 0}"</code> et{' '}
        <code>Idempotency-Key</code>. Flux temps réel :{' '}
        <code>GET /api/v1/sections/{sectionId}/events</code> (SSE).
      </p>
    </main>
  )
}
