'use client'

import {
  RestoreApplyResponse,
  RestorePreviewResponse,
  VersionComparisonResponse,
  VersionListResponse,
  type VersionSummary,
} from '@mespa/contracts'
import { useCallback, useEffect, useState } from 'react'

import { formatScenarioDelta, formatScenarioSeconds, scenarioError, scenarioRequest } from './scenario-utils'

interface ScenarioHistoryProps {
  sectionId: string
  token: string
  currentVersion: number
  permissions: string[]
  onChanged: () => Promise<void>
}

interface RestoreState {
  versionId: string
  reason: string
  expectedVersion: number
  idempotencyKey: string
  preview: RestorePreviewResponse
}

function parameterNumber(version: VersionSummary, key: string): string {
  const value = version.parameters?.[key]
  return typeof value === 'number' ? String(value) : 'non disponible'
}

export function ScenarioHistory({ sectionId, token, currentVersion, permissions, onChanged }: ScenarioHistoryProps) {
  const [versions, setVersions] = useState<VersionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [comparison, setComparison] = useState<VersionComparisonResponse | null>(null)
  const [targetVersionId, setTargetVersionId] = useState('')
  const [reason, setReason] = useState('')
  const [restore, setRestore] = useState<RestoreState | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  const loadVersions = useCallback(async () => {
    setLoading(true)
    try {
      const response = await scenarioRequest(`/api/v1/sections/${sectionId}/versions`)
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Historique indisponible'))
      const payload = VersionListResponse.parse(response.payload)
      setVersions(payload.versions)
      setFrom(current => current || String(payload.versions[0]?.version ?? ''))
      setTo(current => current || String(payload.versions.at(-1)?.version ?? ''))
      setTargetVersionId(current => current || payload.versions[0]?.id || '')
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Historique indisponible')
    } finally {
      setLoading(false)
    }
  }, [sectionId])

  useEffect(() => { void loadVersions() }, [loadVersions, currentVersion])
  useEffect(() => {
    setRestore(null)
    setConfirmed(false)
  }, [targetVersionId, reason, currentVersion])

  const compareVersions = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await scenarioRequest(`/api/v1/sections/${sectionId}/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Comparaison refusée'))
      setComparison(VersionComparisonResponse.parse(response.payload))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Comparaison refusée')
    } finally {
      setBusy(false)
    }
  }

  const previewRestore = async () => {
    if (!targetVersionId || !reason.trim()) {
      setError('Une version cible et un motif sont requis.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await scenarioRequest(`/api/v1/versions/${targetVersionId}/restore-preview`, {
        method: 'POST',
        token,
        body: { schemaVersion: 1, reason: reason.trim() },
      })
      if (response.status !== 202) throw new Error(scenarioError(response.payload, 'Restauration refusée par les contraintes actuelles'))
      const preview = RestorePreviewResponse.parse(response.payload)
      setRestore({
        versionId: targetVersionId,
        reason: reason.trim(),
        expectedVersion: preview.expectedVersion,
        idempotencyKey: crypto.randomUUID(),
        preview,
      })
      setConfirmed(false)
    } catch (caught) {
      setRestore(null)
      setError(caught instanceof Error ? caught.message : 'Restauration refusée')
      await loadVersions()
    } finally {
      setBusy(false)
    }
  }

  const applyRestore = async () => {
    if (!restore || !confirmed || !permissions.includes('planning.restore')) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await scenarioRequest(`/api/v1/versions/${restore.versionId}/restore`, {
        method: 'POST',
        token,
        body: { schemaVersion: 1, previewToken: restore.preview.previewToken, reason: restore.reason },
        ifMatch: restore.expectedVersion,
        idempotencyKey: restore.idempotencyKey,
      })
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Confirmation de restauration refusée'))
      const result = RestoreApplyResponse.parse(response.payload)
      setNotice(`Restauration créée en version ${result.planVersion} depuis la version ${result.restoredFromVersion}.`)
      setRestore(null)
      setConfirmed(false)
      await loadVersions()
      await onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Confirmation refusée')
      await loadVersions()
    } finally {
      setBusy(false)
    }
  }

  const canRestore = permissions.includes('planning.restore')
  return (
    <section aria-labelledby="history-title" data-testid="scenario-history">
      <h2 id="history-title">Historique et restauration</h2>
      <p>Les versions intermédiaires et le réalisé sont conservés. Une restauration crée toujours une nouvelle version après revalidation des contraintes actuelles.</p>
      {error ? <div className="error" role="alert" data-testid="history-error">{error}</div> : null}
      {notice ? <div className="success" role="status">{notice}</div> : null}
      {loading ? <p role="status">Chargement de l’historique…</p> : (
        <div className="table-scroll"><table>
          <caption>Versions, parents, auteurs et paramètres</caption>
          <thead><tr><th>Version</th><th>Parent</th><th>Source / simulation</th><th>Auteur</th><th>Date</th><th>Motif</th><th>Profil</th><th>Paramètres</th><th>Écarts</th></tr></thead>
          <tbody>{versions.map(version => (
            <tr key={version.id} data-version={version.version}>
              <td>{version.version}</td>
              <td>{version.parentVersion ?? 'racine'}</td>
              <td>{version.source}<br /><small>{version.simulationId ?? 'commande manuelle'}</small></td>
              <td>{version.actorName ?? version.actorId ?? 'système'}</td>
              <td>{version.createdAt}</td>
              <td>{version.motive}</td>
              <td>{version.profileId ? `${version.profileId} · v${version.profileVersion ?? '…'}` : 'non disponible'}</td>
              <td>grain {parameterNumber(version, 'seed')} · budget {parameterNumber(version, 'timeBudgetSeconds')} s · hypothèses {Array.isArray(version.parameters?.hypotheses) ? version.parameters.hypotheses.length : 'non disponible'}</td>
              <td>{version.changes.length} opération(s) · {version.segments.length} segment(s)</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}

      <div className="card">
        <h3>Comparer deux versions</h3>
        <div className="scenario-toolbar">
          <label>Version de référence
            <select value={from} onChange={event => { setFrom(event.target.value); setComparison(null) }} data-testid="history-from">
              {versions.map(version => <option key={version.id} value={version.version}>{version.version}</option>)}
            </select>
          </label>
          <label>Version comparée
            <select value={to} onChange={event => { setTo(event.target.value); setComparison(null) }} data-testid="history-to">
              {versions.map(version => <option key={version.id} value={version.version}>{version.version}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void compareVersions()} disabled={busy || !from || !to} data-testid="history-compare">Comparer les versions</button>
        </div>
        {comparison ? (
          <div className="table-scroll"><table data-testid="history-comparison">
            <caption>Écarts signés {comparison.to.version} − {comparison.from.version}</caption>
            <thead><tr><th>Mesure</th><th>Référence</th><th>Comparée</th><th>Écart</th></tr></thead>
            <tbody>
              {([
                ['ofIncomplets', 'OF incomplets', 'count'],
                ['ofSansEcheance', 'OF sans échéance', 'count'],
                ['retardCumuleSeconds', 'Retard cumulé', 'seconds'],
                ['retardMaxSeconds', 'Retard maximal', 'seconds'],
                ['ofUrgentsEnRetard', 'Urgences en retard', 'count'],
                ['operationsDeplacees', 'Opérations déplacées', 'count'],
                ['decalageAbsoluSeconds', 'Décalages absolus', 'seconds'],
                ['setupCount', 'Réglages', 'count'],
                ['setupSeconds', 'Durée des réglages', 'seconds'],
              ] as const).map(([key, label, unit]) => <tr key={key}>
                <th>{label}</th>
                <td>{unit === 'seconds' ? formatScenarioSeconds(comparison.from.indicateurs[key]) : comparison.from.indicateurs[key]}</td>
                <td>{unit === 'seconds' ? formatScenarioSeconds(comparison.to.indicateurs[key]) : comparison.to.indicateurs[key]}</td>
                <td>{formatScenarioDelta(comparison.ecarts[key], null, unit)}</td>
              </tr>)}
            </tbody>
          </table></div>
        ) : null}
      </div>

      <div className="card">
        <h3>Prévisualiser puis confirmer une restauration</h3>
        <label>Version cible
          <select value={targetVersionId} onChange={event => setTargetVersionId(event.target.value)} data-testid="restore-target">
            {versions.map(version => <option key={version.id} value={version.id}>Version {version.version} · {version.motive}</option>)}
          </select>
        </label>
        <label>Motif de la restauration<input value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} data-testid="restore-reason" /></label>
        <button type="button" onClick={() => void previewRestore()} disabled={busy || !canRestore || !targetVersionId || !reason.trim()} data-testid="restore-preview">
          Prévisualiser avec les contraintes actuelles
        </button>
        {!canRestore ? <p className="permissions">La comparaison reste disponible, mais le droit planning.restore est requis pour restaurer.</p> : null}
        {restore ? (
          <div data-testid="restore-preview-result">
            <p>Cible {restore.preview.targetVersion} · version attendue {restore.preview.expectedVersion} · expiration {restore.preview.expiresAt} · {restore.preview.modifications} opération(s) modifiée(s).</p>
            <div className="table-scroll"><table>
              <thead><tr><th>Opération</th><th>OF</th><th>Avant</th><th>Après</th></tr></thead>
              <tbody>{restore.preview.differences.map(difference => <tr key={difference.operationId}>
                <td>{difference.operationId}</td><td>{difference.orderId}</td>
                <td>{difference.before.map(segment => `${segment.startAt} → ${segment.endAt} sur ${segment.slotId}`).join(' · ') || 'non placé'}</td>
                <td>{difference.after.map(segment => `${segment.startAt} → ${segment.endAt} sur ${segment.slotId}`).join(' · ') || 'non placé'}</td>
              </tr>)}</tbody>
            </table></div>
            <label className="inline"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} data-testid="restore-confirm-check" />Je confirme la création d’une nouvelle version depuis cette prévisualisation.</label>
            <button type="button" onClick={() => void applyRestore()} disabled={busy || !confirmed || restore.expectedVersion !== currentVersion} data-testid="restore-apply">
              Confirmer la restauration en version {restore.expectedVersion + 1}
            </button>
            {restore.expectedVersion !== currentVersion ? <p className="error">La version courante a changé. Une nouvelle prévisualisation est obligatoire.</p> : null}
          </div>
        ) : null}
      </div>
    </section>
  )
}
