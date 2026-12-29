'use client'

import {
  ProfileListResponse,
  ProfilePreviewResponse,
  PublishProfileResponse,
  SchedulingProfileDefinition,
  ScenarioListResponse,
  ScenarioOptionsResponse,
  SimulationAccepted,
  SimulationApplyResponse,
  SimulationPreviewResponse,
  SimulationView,
  type CreateSimulation,
  type SchedulingProfileView,
  type SimulationSummary,
} from '@mespa/contracts'
import { lireResultatScenario } from '@mespa/domain'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'

import { useCsrf } from './command-form'
import type { GanttProjection } from './gantt-types'
import { ScenarioComparison, ScenarioExplanation } from './scenario-comparison'
import { ScenarioHistory } from './scenario-history'
import {
  APPLICATION_REFUSAL_LABELS,
  CYCLE_LABELS,
  JOB_LABELS,
  applicationAccess,
  formatScenarioDelta,
  formatScenarioSeconds,
  scenarioError,
  scenarioRequest,
} from './scenario-utils'

interface ScenarioConsoleProps {
  sectionId: string
  projection: GanttProjection
  range: { from: string; to: string }
  onRefreshPlan: () => Promise<void>
  onSourceOperation: (operationId: string) => void
}

interface PreviewState {
  scenarioId: string
  profileId: string
  workOrderIds: string[]
  expectedVersion: number
  idempotencyKey: string
  data: SimulationPreviewResponse
}

type HypothesisKind = 'none' | CreateSimulation['hypotheses'][number]['kind']
type ScenarioHypothesis = CreateSimulation['hypotheses'][number]

function definitionFromView(profile: SchedulingProfileView): SchedulingProfileDefinition {
  return SchedulingProfileDefinition.parse({
    code: profile.code,
    priorities: profile.priorities.map(criterion => ({ ...criterion, enabled: criterion.enabled ?? true })),
    objective: profile.objective,
    zones: profile.zones,
  })
}

function sameIds(left: string[], right: string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
}

function clampHorizon(value: number): number {
  return Math.min(90 * 86400, Math.max(60, Math.floor(value)))
}

export function ScenarioConsole({ sectionId, projection, range, onRefreshPlan, onSourceOperation }: ScenarioConsoleProps) {
  const { token } = useCsrf()
  const [options, setOptions] = useState<ScenarioOptionsResponse | null>(null)
  const [profiles, setProfiles] = useState<SchedulingProfileView[]>([])
  const [profileId, setProfileId] = useState('')
  const [profileDraft, setProfileDraft] = useState<SchedulingProfileDefinition | null>(null)
  const [profileReason, setProfileReason] = useState('')
  const [profilePreview, setProfilePreview] = useState<ProfilePreviewResponse | null>(null)
  const [workOrderIds, setWorkOrderIds] = useState<string[]>([])
  const [horizonSeconds, setHorizonSeconds] = useState(() => clampHorizon((Date.parse(range.to) - Date.parse(range.from)) / 1000))
  const [label, setLabel] = useState('')
  const [seed, setSeed] = useState(42)
  const [threads, setThreads] = useState(1)
  const [budget, setBudget] = useState(5)
  const [deterministicBudget, setDeterministicBudget] = useState('')
  const [parentSimulationId, setParentSimulationId] = useState<string | null>(null)
  const [hypothesisKind, setHypothesisKind] = useState<HypothesisKind>('none')
  const [hypothesisLabel, setHypothesisLabel] = useState('')
  const [hypothesisDetail, setHypothesisDetail] = useState('')
  const [hypothesisResourceId, setHypothesisResourceId] = useState('')
  const [hypothesisOrderId, setHypothesisOrderId] = useState('')
  const [hypothesisStart, setHypothesisStart] = useState(range.from)
  const [hypothesisEnd, setHypothesisEnd] = useState(() => new Date(Date.parse(range.from) + 3600_000).toISOString())
  const [hypothesisWeight, setHypothesisWeight] = useState(1)
  const [hypothesisValidUntil, setHypothesisValidUntil] = useState('')
  const [scenarios, setScenarios] = useState<SimulationSummary[]>([])
  const [details, setDetails] = useState<Map<string, SimulationView>>(new Map())
  const [activeId, setActiveId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [applySelection, setApplySelection] = useState<string[]>([])
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [remainingIds, setRemainingIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const formRef = useRef<HTMLElement | null>(null)

  const loadScenarioList = useCallback(async () => {
    const response = await scenarioRequest(`/api/v1/sections/${sectionId}/scenarios?limit=50`)
    if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Scénarios indisponibles'))
    const payload = ScenarioListResponse.parse(response.payload)
    setScenarios(payload.scenarios)
    return payload.scenarios
  }, [sectionId])

  const loadDetails = useCallback(async (ids: string[]) => {
    const uniqueIds = [...new Set(ids.filter(Boolean))]
    const loaded = await Promise.all(uniqueIds.map(async id => {
      const response = await scenarioRequest(`/api/v1/simulations/${id}`)
      if (response.status !== 200) throw new Error(scenarioError(response.payload, `Scénario ${id} indisponible`))
      return SimulationView.parse(response.payload)
    }))
    setDetails(current => {
      const next = new Map(current)
      for (const scenario of loaded) next.set(scenario.simulationId, scenario)
      return next
    })
    return loaded
  }, [])

  const loadDirectory = useCallback(async () => {
    setLoading(true)
    try {
      const [optionsResponse, profilesResponse] = await Promise.all([
        scenarioRequest(`/api/v1/sections/${sectionId}/scenario-options`),
        scenarioRequest(`/api/v1/sections/${sectionId}/profiles`),
      ])
      if (optionsResponse.status !== 200) throw new Error(scenarioError(optionsResponse.payload, 'Options de scénario indisponibles'))
      if (profilesResponse.status !== 200) throw new Error(scenarioError(profilesResponse.payload, 'Profils indisponibles'))
      const nextOptions = ScenarioOptionsResponse.parse(optionsResponse.payload)
      const nextProfiles = ProfileListResponse.parse(profilesResponse.payload).profiles
      setOptions(nextOptions)
      setProfiles(nextProfiles)
      setWorkOrderIds(current => current.length > 0 ? current : nextOptions.workOrders.map(order => order.id))
      setProfileId(current => {
        if (current && nextProfiles.some(profile => profile.id === current)) return current
        const latest = nextProfiles.at(-1)
        if (latest) setProfileDraft(definitionFromView(latest))
        return latest?.id ?? ''
      })
      await loadScenarioList()
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Initialisation impossible')
    } finally {
      setLoading(false)
    }
  }, [loadScenarioList, sectionId])

  useEffect(() => {
    const parameters = new URLSearchParams(window.location.search)
    const initialActive = parameters.get('simulation')
    const initialSelection = parameters.get('compare')?.split(',').filter(Boolean) ?? []
    if (initialActive) setActiveId(initialActive)
    if (initialSelection.length > 0) setSelectedIds(initialSelection.slice(0, 2))
    void loadDirectory().then(() => loadDetails([...(initialActive ? [initialActive] : []), ...initialSelection])).catch(caught => {
      setError(caught instanceof Error ? caught.message : 'Initialisation impossible')
    })
  }, [loadDirectory, loadDetails])

  const rememberUrl = useCallback((nextActive: string | null, nextSelected: string[]) => {
    const url = new URL(window.location.href)
    if (nextActive) url.searchParams.set('simulation', nextActive)
    else url.searchParams.delete('simulation')
    if (nextSelected.length > 0) url.searchParams.set('compare', nextSelected.join(','))
    else url.searchParams.delete('compare')
    window.history.replaceState(null, '', `${url.pathname}${url.search}`)
  }, [])

  const refreshScenarios = useCallback(async () => {
    await Promise.all([loadScenarioList(), loadDetails([activeId, ...selectedIds].filter((id): id is string => Boolean(id)))])
  }, [activeId, loadDetails, loadScenarioList, selectedIds])

  useEffect(() => {
    const runningIds = [activeId, ...selectedIds].filter((id): id is string => Boolean(id)).filter(id => {
      const scenario = details.get(id)
      return scenario?.job.state === 'QUEUED' || scenario?.job.state === 'RUNNING'
    })
    if (runningIds.length === 0) return
    const interval = setInterval(() => {
      void Promise.all([loadDetails(runningIds), loadScenarioList()]).catch(caught => {
        setError(caught instanceof Error ? caught.message : 'Suivi interrompu')
      })
    }, 2000)
    return () => clearInterval(interval)
  }, [activeId, details, loadDetails, loadScenarioList, selectedIds])

  const activeScenario = activeId ? details.get(activeId) : undefined
  const selectedScenarios = selectedIds.flatMap(id => {
    const scenario = details.get(id)
    return scenario ? [scenario] : []
  })
  const selectedProfile = profiles.find(profile => profile.id === profileId)
  const profileDirty = Boolean(selectedProfile && profileDraft && JSON.stringify(definitionFromView(selectedProfile)) !== JSON.stringify(profileDraft))
  const permissions = options?.permissions ?? activeScenario?.permissions ?? []
  const activeResult = useMemo(() => activeScenario?.resultat ? lireResultatScenario(activeScenario.resultat.payload) : null, [activeScenario])

  useEffect(() => {
    setApplySelection(activeScenario?.selection ?? [])
    setPreview(null)
    setConfirmed(false)
    setRemainingIds([])
  }, [activeId, activeScenario?.input?.inputId])

  const previewCurrent = Boolean(preview && activeScenario &&
    preview.scenarioId === activeScenario.simulationId &&
    preview.profileId === activeScenario.profileId &&
    preview.profileId === profileId &&
    sameIds(preview.workOrderIds, applySelection) &&
    preview.expectedVersion === projection.version)

  useEffect(() => {
    if (preview && !previewCurrent) {
      setPreview(null)
      setConfirmed(false)
    }
  }, [preview, previewCurrent])

  useEffect(() => {
    setPreview(null)
    setConfirmed(false)
    setProfilePreview(null)
  }, [profileDraft, horizonSeconds])

  const access = activeScenario ? applicationAccess({
    scenario: activeScenario,
    permissions,
    currentVersion: projection.version,
    previewExpectedVersion: previewCurrent && preview ? preview.expectedVersion : null,
    confirmed,
  }) : { allowed: false, reason: 'PREVIEW' as const }

  const selectProfile = (id: string) => {
    setProfileId(id)
    const profile = profiles.find(candidate => candidate.id === id)
    setProfileDraft(profile ? definitionFromView(profile) : null)
    setProfilePreview(null)
    setPreview(null)
  }

  const toggleWorkOrder = (id: string) => {
    setWorkOrderIds(current => current.includes(id) ? current.filter(candidate => candidate !== id) : [...current, id])
    setProfilePreview(null)
    setPreview(null)
    setConfirmed(false)
  }

  const toggleComparison = (id: string) => {
    setSelectedIds(current => {
      if (current.includes(id)) {
        const next = current.filter(candidate => candidate !== id)
        rememberUrl(activeId, next)
        return next
      }
      if (current.length >= 2) {
        setError('Deux variantes au maximum peuvent être comparées simultanément.')
        return current
      }
      const next = [...current, id]
      rememberUrl(activeId, next)
      return next
    })
    setError(null)
  }

  const followScenario = (id: string) => {
    setActiveId(id)
    rememberUrl(id, selectedIds)
    void loadDetails([id]).catch(caught => setError(caught instanceof Error ? caught.message : 'Lecture impossible'))
  }

  const buildHypothesis = (): ScenarioHypothesis | null => {
    if (hypothesisKind === 'none') return null
    if (!hypothesisLabel.trim() || !hypothesisDetail.trim()) throw new Error('Libellé et détail de l’hypothèse sont requis.')
    const common = { label: hypothesisLabel.trim(), detail: hypothesisDetail.trim() }
    if (hypothesisKind === 'urgency') {
      const workOrderId = hypothesisOrderId || workOrderIds[0]
      if (!workOrderId) throw new Error('Sélectionnez un OF pour l’urgence.')
      return {
        kind: 'urgency', ...common, workOrderId, weight: hypothesisWeight,
        validUntil: hypothesisValidUntil || undefined,
      }
    }
    if (!hypothesisResourceId) throw new Error('Sélectionnez une ressource pour la variante de capacité.')
    if (!Number.isFinite(Date.parse(hypothesisStart)) || !Number.isFinite(Date.parse(hypothesisEnd)) || Date.parse(hypothesisEnd) <= Date.parse(hypothesisStart)) {
      throw new Error('Bornes ISO de l’hypothèse invalides.')
    }
    return {
      kind: hypothesisKind,
      ...common,
      resourceId: hypothesisResourceId,
      startAt: new Date(hypothesisStart).toISOString(),
      endAt: new Date(hypothesisEnd).toISOString(),
    }
  }

  const createScenario = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setNotice(null)
    if (!token) {
      setError('Jeton CSRF indisponible.')
      return
    }
    if (!profileId || workOrderIds.length === 0) {
      setError('Un profil et au moins un OF sont requis.')
      return
    }
    setBusy(true)
    try {
      const hypothesis = buildHypothesis()
      const deterministicTimeBudget = deterministicBudget.trim() ? Number(deterministicBudget) : undefined
      if (deterministicTimeBudget !== undefined && (!Number.isFinite(deterministicTimeBudget) || deterministicTimeBudget <= 0 || deterministicTimeBudget > 3600)) {
        throw new Error('Le budget déterministe doit être strictement positif et borné à 3 600.')
      }
      const response = await scenarioRequest('/api/v1/simulations', {
        method: 'POST',
        token,
        idempotencyKey: crypto.randomUUID(),
        body: {
          schemaVersion: 1,
          sectionId,
          horizonSeconds: clampHorizon(horizonSeconds),
          profileId,
          workOrderIds,
          label: label.trim(),
          parameters: { seed, threads, timeBudgetSeconds: budget, deterministicTimeBudget },
          hypotheses: hypothesis ? [hypothesis] : [],
          parentSimulationId: parentSimulationId ?? undefined,
        },
      })
      if (response.status !== 202) throw new Error(scenarioError(response.payload, 'Création du calcul refusée'))
      const accepted = SimulationAccepted.parse(response.payload)
      const nextSelected = [...selectedIds.filter(id => id !== accepted.simulationId), accepted.simulationId].slice(-2)
      setActiveId(accepted.simulationId)
      setSelectedIds(nextSelected)
      rememberUrl(accepted.simulationId, nextSelected)
      setParentSimulationId(null)
      setPreview(null)
      setNotice(`Calcul accepté (202) : job ${accepted.jobId} en attente. Aucun engagement n’a été modifié.`)
      await Promise.all([loadScenarioList(), loadDetails([accepted.simulationId])])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Création refusée')
    } finally {
      setBusy(false)
    }
  }

  const newLinkedAttempt = () => {
    if (!activeScenario) return
    setParentSimulationId(activeScenario.simulationId)
    setLabel(`${activeScenario.label || 'Variante'} — nouvelle tentative`)
    setNotice('La prochaine création sera liée au scénario suivi comme nouvelle variante.')
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const discardScenario = async () => {
    if (!activeScenario || !window.confirm('Abandonner ce scénario sans toucher aux engagements ?')) return
    setBusy(true)
    setError(null)
    try {
      const response = await scenarioRequest(`/api/v1/simulations/${activeScenario.simulationId}/discard`, {
        method: 'POST', token, body: {},
      })
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Abandon refusé'))
      setNotice('Scénario abandonné. Les engagements sont inchangés.')
      setPreview(null)
      await Promise.all([refreshScenarios(), onRefreshPlan()])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Abandon refusé')
    } finally {
      setBusy(false)
    }
  }

  const previewApplication = async () => {
    if (!activeScenario || applySelection.length === 0) {
      setError('Sélectionnez au moins un OF entier.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await scenarioRequest(`/api/v1/simulations/${activeScenario.simulationId}/preview`, {
        method: 'POST',
        token,
        body: { schemaVersion: 1, workOrderIds: applySelection },
      })
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Prévisualisation refusée'))
      const data = SimulationPreviewResponse.parse(response.payload)
      setPreview({
        scenarioId: activeScenario.simulationId,
        profileId,
        workOrderIds: [...applySelection].sort(),
        expectedVersion: data.expectedVersion,
        idempotencyKey: crypto.randomUUID(),
        data,
      })
      setConfirmed(false)
      setNotice('Prévisualisation serveur à jour. Vérifiez les effets avant de confirmer.')
    } catch (caught) {
      setPreview(null)
      setError(caught instanceof Error ? caught.message : 'Prévisualisation refusée')
    } finally {
      setBusy(false)
    }
  }

  const applyScenario = async () => {
    if (!activeScenario || !previewCurrent || !preview || !access.allowed || !reason.trim()) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await scenarioRequest(`/api/v1/simulations/${activeScenario.simulationId}/apply`, {
        method: 'POST',
        token,
        body: {
          schemaVersion: 1,
          workOrderIds: preview.data.workOrderIds,
          previewToken: preview.data.previewToken,
          reason: reason.trim(),
        },
        ifMatch: preview.expectedVersion,
        idempotencyKey: preview.idempotencyKey,
      })
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Application refusée, aucun réessai automatique'))
      const result = SimulationApplyResponse.parse(response.payload)
      setRemainingIds(result.remainingWorkOrderIds)
      setNotice(`Version ${result.planVersion} engagée pour ${result.appliedWorkOrderIds.length} OF.${result.variantRequired ? ' Une variante est requise pour le reliquat.' : ''}`)
      setPreview(null)
      setConfirmed(false)
      await Promise.all([refreshScenarios(), onRefreshPlan()])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Application refusée')
    } finally {
      setBusy(false)
    }
  }

  const proposeRemainder = () => {
    if (!activeScenario || remainingIds.length === 0) return
    setWorkOrderIds(remainingIds)
    setParentSimulationId(activeScenario.simulationId)
    setLabel(`Reliquat de ${activeScenario.label || activeScenario.simulationId}`)
    setNotice('Le reliquat est sélectionné. Lancez une nouvelle variante liée après avoir vérifié les hypothèses.')
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const previewProfile = async () => {
    if (workOrderIds.length !== 2 || !options || (!profileId && !profileDraft)) {
      setError('Sélectionnez exactement deux OF et un profil pour l’aperçu.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const response = await scenarioRequest(`/api/v1/sections/${sectionId}/profiles/preview`, {
        method: 'POST',
        token,
        body: {
          schemaVersion: 1,
          workOrderIds,
          profileId: profileDirty ? undefined : profileId,
          profile: profileDirty && profileDraft ? profileDraft : undefined,
          referenceDate: options.serverTime,
          horizonSeconds: clampHorizon(horizonSeconds),
        },
      })
      if (response.status !== 200) throw new Error(scenarioError(response.payload, 'Aperçu du classement refusé'))
      setProfilePreview(ProfilePreviewResponse.parse(response.payload))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Aperçu refusé')
    } finally {
      setBusy(false)
    }
  }

  const publishProfile = async () => {
    if (!selectedProfile || !profileDraft || !profileDirty || !profileReason.trim()) {
      setError('Modifiez le profil et saisissez un motif de publication.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const response = await scenarioRequest(`/api/v1/sections/${sectionId}/profiles`, {
        method: 'POST',
        token,
        idempotencyKey: crypto.randomUUID(),
        body: {
          schemaVersion: 1,
          baseProfileId: selectedProfile.id,
          reason: profileReason.trim(),
          profile: profileDraft,
        },
      })
      if (response.status !== 201) throw new Error(scenarioError(response.payload, 'Publication du profil refusée'))
      const published = PublishProfileResponse.parse(response.payload)
      setNotice('Nouvelle version de profil publiée sans réécrire les scénarios existants.')
      setProfileReason('')
      await loadDirectory()
      setProfileId(published.id)
      setProfileDraft(definitionFromView(published))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Publication refusée')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="scenario-console" data-testid="scenario-console">
      <header>
        <h2>Scénarios, comparaison et restauration</h2>
        <p>Les calculs sont lancés depuis le Gantt sur les OF et contraintes persistés. Aucun JSON métier n’est à saisir.</p>
      </header>
      {error ? <div className="error" role="alert" data-testid="scenario-error">{error}</div> : null}
      {notice ? <div className="success" role="status" data-testid="scenario-notice">{notice}</div> : null}
      {loading ? <p role="status">Chargement des scénarios…</p> : null}

      <section ref={formRef} aria-labelledby="scenario-parameters" data-testid="scenario-parameters">
        <h2 id="scenario-parameters">1 · Paramétrage et variantes</h2>
        <form onSubmit={createScenario} className="card" data-testid="scenario-create">
          <div className="scenario-grid">
            <label>Section<input value={projection.section?.name ?? projection.section?.code ?? sectionId} readOnly /></label>
            <label>Horizon en secondes<input type="number" min={60} max={90 * 86400} value={horizonSeconds} onChange={event => setHorizonSeconds(Number(event.target.value))} data-testid="scenario-horizon" /></label>
            <label>Profil
              <select value={profileId} onChange={event => selectProfile(event.target.value)} data-testid="scenario-profile">
                {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.code} · version {profile.version}</option>)}
              </select>
            </label>
            <label>Libellé de la variante<input value={label} onChange={event => setLabel(event.target.value)} maxLength={200} data-testid="scenario-label" /></label>
            <label>Graine<input type="number" min={0} value={seed} onChange={event => setSeed(Number(event.target.value))} /></label>
            <label>Fils<input type="number" min={1} max={64} value={threads} onChange={event => setThreads(Number(event.target.value))} /></label>
            <label>Budget en secondes<input type="number" min={1} max={3600} value={budget} onChange={event => setBudget(Number(event.target.value))} data-testid="scenario-budget" /></label>
            <label>Budget déterministe facultatif<input value={deterministicBudget} onChange={event => setDeterministicBudget(event.target.value)} data-testid="scenario-deterministic-budget" /></label>
          </div>
          <fieldset>
            <legend>OF entiers sélectionnés</legend>
            {options?.workOrders.length ? options.workOrders.map(order => (
              <label className="inline" key={order.id}>
                <input type="checkbox" checked={workOrderIds.includes(order.id)} onChange={() => toggleWorkOrder(order.id)} data-testid={`scenario-order-${order.id}`} />
                {order.reference ?? order.id} · {order.state} · {order.operationCount} opération(s){order.urgency ? ' · urgent' : ''}
              </label>
            )) : <p>Aucun OF libéré dans cette section.</p>}
          </fieldset>
          <fieldset>
            <legend>Hypothèse de la prochaine variante</legend>
            <div className="scenario-toolbar">
              <button type="button" onClick={() => setHypothesisKind('breakdown')} data-testid="variant-breakdown">Variante panne</button>
              <button type="button" onClick={() => setHypothesisKind('urgency')} data-testid="variant-urgency">Nouvel OF urgent</button>
              <button type="button" onClick={() => setHypothesisKind('overtime')} data-testid="variant-overtime">Heures supplémentaires</button>
              <button type="button" onClick={() => setHypothesisKind('none')}>Sans hypothèse</button>
            </div>
            <label>Type
              <select value={hypothesisKind} onChange={event => setHypothesisKind(event.target.value as HypothesisKind)} data-testid="hypothesis-kind">
                <option value="none">Aucune</option><option value="breakdown">Panne</option><option value="urgency">Urgence</option><option value="overtime">Heures supplémentaires</option>
              </select>
            </label>
            {hypothesisKind !== 'none' ? (
              <>
                <label>Libellé<input value={hypothesisLabel} onChange={event => setHypothesisLabel(event.target.value)} maxLength={200} data-testid="hypothesis-label" /></label>
                <label>Détail<input value={hypothesisDetail} onChange={event => setHypothesisDetail(event.target.value)} maxLength={1000} data-testid="hypothesis-detail" /></label>
                {hypothesisKind === 'urgency' ? (
                  <>
                    <label>OF concerné
                      <select value={hypothesisOrderId} onChange={event => setHypothesisOrderId(event.target.value)} data-testid="hypothesis-order">
                        <option value="">Premier OF sélectionné</option>
                        {options?.workOrders.filter(order => workOrderIds.includes(order.id)).map(order => <option key={order.id} value={order.id}>{order.reference ?? order.id}</option>)}
                      </select>
                    </label>
                    <label>Poids<input type="number" min={1} max={100} value={hypothesisWeight} onChange={event => setHypothesisWeight(Number(event.target.value))} data-testid="hypothesis-weight" /></label>
                    <label>Valide jusqu’au (facultatif)<input value={hypothesisValidUntil} onChange={event => setHypothesisValidUntil(event.target.value)} data-testid="hypothesis-valid-until" /></label>
                  </>
                ) : (
                  <>
                    <label>Ressource
                      <select value={hypothesisResourceId} onChange={event => setHypothesisResourceId(event.target.value)} data-testid="hypothesis-resource">
                        <option value="">Sélectionner</option>
                        {options?.resources.map(resource => <option key={resource.id} value={resource.id}>{resource.code}</option>)}
                      </select>
                    </label>
                    <label>Début ISO<input value={hypothesisStart} onChange={event => setHypothesisStart(event.target.value)} data-testid="hypothesis-start" /></label>
                    <label>Fin ISO<input value={hypothesisEnd} onChange={event => setHypothesisEnd(event.target.value)} data-testid="hypothesis-end" /></label>
                  </>
                )}
                <p className="empty">L’hypothèse reste dans le scénario. Le serveur refusera son engagement si elle n’est pas devenue effective et autorisée.</p>
              </>
            ) : null}
          </fieldset>
          {parentSimulationId ? <p className="permissions">Variante liée au parent {parentSimulationId}.</p> : null}
          <button type="submit" disabled={busy || !token || !permissions.includes('aps.simulate') || !profileId || workOrderIds.length === 0} data-testid="scenario-submit">
            Lancer le calcul (202)
          </button>
          {!permissions.includes('aps.simulate') ? <p className="permissions">Le droit aps.simulate est requis pour lancer un calcul.</p> : null}
        </form>

        {profileDraft ? (
          <div className="card" data-testid="profile-editor">
            <h3>Profil sélectionné et aperçu du classement</h3>
            <p>Les rangs 1 et 2 protègent les encours et verrous. Toute publication crée une version immuable.</p>
            <div className="scenario-grid">
              <label>Seuil de gel (s)<input type="number" min={0} value={profileDraft.zones.frozenUntilSeconds} disabled={!permissions.includes('aps.profile.publish')} onChange={event => setProfileDraft(current => current ? { ...current, zones: { ...current.zones, frozenUntilSeconds: Number(event.target.value) } } : current)} data-testid="profile-frozen" /></label>
              <label>Seuil de zone limitée (s)<input type="number" min={1} value={profileDraft.zones.limitedUntilSeconds} disabled={!permissions.includes('aps.profile.publish')} onChange={event => setProfileDraft(current => current ? { ...current, zones: { ...current.zones, limitedUntilSeconds: Number(event.target.value) } } : current)} data-testid="profile-limited" /></label>
            </div>
            <div className="table-scroll"><table>
              <caption>Priorités et objectifs du profil</caption>
              <thead><tr><th>Rang</th><th>Critère</th><th>Poids</th><th>Actif</th></tr></thead>
              <tbody>{profileDraft.priorities.map((criterion, index) => <tr key={criterion.code}>
                <td><input aria-label={`Rang ${criterion.code}`} type="number" min={1} max={6} value={criterion.rank} disabled={criterion.rank <= 2 || !permissions.includes('aps.profile.publish')} onChange={event => setProfileDraft(current => current ? { ...current, priorities: current.priorities.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, rank: Number(event.target.value) } : candidate) } : current)} /></td>
                <td>{criterion.code}</td>
                <td><input aria-label={`Poids ${criterion.code}`} type="number" min={0} max={100} value={criterion.weight} disabled={criterion.rank <= 2 || !permissions.includes('aps.profile.publish')} onChange={event => setProfileDraft(current => current ? { ...current, priorities: current.priorities.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, weight: Number(event.target.value) } : candidate) } : current)} /></td>
                <td><input aria-label={`Actif ${criterion.code}`} type="checkbox" checked={criterion.enabled} disabled={criterion.rank <= 2 || !permissions.includes('aps.profile.publish')} onChange={event => setProfileDraft(current => current ? { ...current, priorities: current.priorities.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, enabled: event.target.checked } : candidate) } : current)} /></td>
              </tr>)}</tbody>
            </table></div>
            <div className="table-scroll"><table>
              <caption>Poids des cinq niveaux lexicographiques</caption>
              <tbody>{profileDraft.objective.levels.map((level, index) => <tr key={level.name}>
                <th>{index + 1} · {level.name}</th>
                <td><input aria-label={`Poids objectif ${level.name}`} type="number" min={1} max={1000} value={level.weight} disabled={!permissions.includes('aps.profile.publish')} onChange={event => setProfileDraft(current => current ? { ...current, objective: { levels: current.objective.levels.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, weight: Number(event.target.value) } : candidate) } } : current)} /></td>
              </tr>)}</tbody>
            </table></div>
            <button type="button" onClick={() => void previewProfile()} disabled={busy || workOrderIds.length !== 2} data-testid="profile-preview">Aperçu du classement de deux OF</button>
            {permissions.includes('aps.profile.publish') ? (
              <>
                <label>Motif de publication<input value={profileReason} onChange={event => setProfileReason(event.target.value)} maxLength={1000} data-testid="profile-reason" /></label>
                <button type="button" onClick={() => void publishProfile()} disabled={busy || !profileDirty || !profileReason.trim()} data-testid="profile-publish">Publier une nouvelle version</button>
              </>
            ) : <p className="permissions">Lecture seule : le droit aps.profile.publish est requis pour modifier et publier.</p>}
            {profilePreview ? (
              <div data-testid="profile-preview-result">
                <p>Premier : {profilePreview.firstOrderId} · second : {profilePreview.secondOrderId} · critères départageants : {profilePreview.departingCriteria.join(', ') || 'aucun'}.</p>
                <ul>{profilePreview.orders.map(order => <li key={order.orderId}>{order.orderId} · score {order.score} · rang initial {order.startingRank}{order.optimizedRank ? ` · rang optimisé ${order.optimizedRank}` : ''} · classe {order.priorityClass}</li>)}</ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section aria-labelledby="scenario-list-title" data-testid="scenario-list">
        <h2 id="scenario-list-title">2 · Suivi des calculs et sélection de deux variantes</h2>
        <button type="button" onClick={() => void refreshScenarios()} disabled={busy}>Relire les scénarios</button>
        <div className="table-scroll"><table>
          <caption>Scénarios persistés · cocher deux variantes pour comparer</caption>
          <thead><tr><th>Comparer</th><th>Suivre</th><th>Variante</th><th>Cycle</th><th>Job</th><th>Solveur</th><th>Contrôleur</th><th>Référence</th><th>Parent</th><th>Mise à jour</th></tr></thead>
          <tbody>{scenarios.map(scenario => (
            <tr key={scenario.simulationId} data-scenario-id={scenario.simulationId} data-cycle={scenario.cycle}>
              <td><input aria-label={`Comparer ${scenario.label || scenario.simulationId}`} type="checkbox" checked={selectedIds.includes(scenario.simulationId)} disabled={selectedIds.length >= 2 && !selectedIds.includes(scenario.simulationId)} onChange={() => toggleComparison(scenario.simulationId)} /></td>
              <td><button type="button" onClick={() => followScenario(scenario.simulationId)} data-testid={`follow-${scenario.simulationId}`}>Suivre</button></td>
              <td>{scenario.label || scenario.simulationId}<br /><small>{scenario.simulationId}</small></td>
              <td>{CYCLE_LABELS[scenario.cycle]}</td>
              <td>{JOB_LABELS[scenario.job.state]} · {scenario.job.elapsedSeconds} s / budget {scenario.job.budgetSeconds ?? 'non disponible'} s · progression {scenario.job.progress === null ? 'non mesurée' : scenario.job.progress}</td>
              <td>{scenario.solverStatus ?? 'non disponible'}</td>
              <td>{scenario.verificationDecision ?? 'non disponible'}</td>
              <td>plan {scenario.planVersion ?? '…'} · profil {scenario.profileVersion ?? '…'}</td>
              <td>{scenario.parentSimulationId ?? '—'}</td>
              <td>{scenario.updatedAt}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </section>

      {activeScenario ? (
        <section aria-labelledby="follow-title" data-testid="scenario-follow" data-scenario-id={activeScenario.simulationId} data-job-state={activeScenario.job.state} data-solver-status={activeScenario.solverStatus ?? 'none'}>
          <h2 id="follow-title">Suivi de {activeScenario.label || activeScenario.simulationId}</h2>
          <dl>
            <div><dt>URL de suivi conservée</dt><dd data-testid="scenario-status-url">/api/v1/simulations/{activeScenario.simulationId}</dd></div>
            <div><dt>Cycle / job</dt><dd>{CYCLE_LABELS[activeScenario.cycle]} · {JOB_LABELS[activeScenario.job.state]} · tentative {activeScenario.job.attempt}</dd></div>
            <div><dt>Temps écoulé / budget</dt><dd>{activeScenario.job.elapsedSeconds} s / {activeScenario.job.budgetSeconds ?? 'non disponible'} s · progression {activeScenario.job.progress === null ? 'non mesurée' : activeScenario.job.progress}</dd></div>
            <div><dt>Statut solveur</dt><dd>{activeScenario.solverStatus ?? 'non disponible'}</dd></div>
            <div><dt>Vérification indépendante</dt><dd>{activeScenario.resultat?.verification?.decision ?? 'non disponible'} · candidat {activeScenario.resultat?.verification?.engagementCandidate ? 'oui' : 'non'}</dd></div>
            <div><dt>Temps solveur mesuré</dt><dd>{activeResult ? `mur ${activeResult.timing.wallTimeSec} s · calcul ${activeResult.timing.solveTimeSec} s · écart ${activeResult.optimalityGap ?? 'non calculable'}` : 'non calculable'}</dd></div>
          </dl>
          {activeScenario.job.lastError ? <p className="error">{activeScenario.job.lastError}</p> : null}
          <div className="scenario-toolbar">
            <button type="button" onClick={newLinkedAttempt} data-testid="scenario-retry">Nouvelle tentative liée</button>
            <button type="button" onClick={() => void discardScenario()} disabled={busy || activeScenario.cycle !== 'DRAFT' || !permissions.includes('aps.discard')} data-testid="scenario-discard">Abandonner sans engagement</button>
          </div>
          <ScenarioExplanation scenario={activeScenario} />
        </section>
      ) : <p className="empty">Suivez un scénario pour afficher son état et ses explications.</p>}

      <ScenarioComparison scenarios={selectedScenarios} baseProjection={projection} onSourceOperation={onSourceOperation} />

      {activeScenario ? (
        <section aria-labelledby="apply-title" data-testid="scenario-apply">
          <h2 id="apply-title">5 · Sélection par OF entiers et application</h2>
          <fieldset>
            <legend>OF à remplacer dans le plan recomposé</legend>
            {activeScenario.input?.workOrders.map(order => (
              <label className="inline" key={order.id}>
                <input type="checkbox" checked={applySelection.includes(order.id)} onChange={() => {
                  setApplySelection(current => current.includes(order.id) ? current.filter(id => id !== order.id) : [...current, order.id])
                  setPreview(null)
                  setConfirmed(false)
                }} data-testid={`apply-order-${order.id}`} />
                {order.externalRef?.number ?? order.id}
              </label>
            ))}
          </fieldset>
          <button type="button" onClick={() => void previewApplication()} disabled={busy || applySelection.length === 0 || !permissions.includes('aps.apply')} data-testid="apply-preview">Refaire la prévisualisation serveur</button>
          {preview && previewCurrent ? (
            <div data-testid="apply-preview-result">
              <p>Version attendue {preview.data.expectedVersion} · expiration {preview.data.expiresAt} · {preview.data.modifications} opération(s) modifiée(s) · {preview.data.exclusions.length} exclusion(s).</p>
              {(preview.data.indicators.after.operationsDeplaceesParZone.limited ?? 0) > 0 ? <p className="empty" data-testid="limited-warning">Avertissement : des déplacements touchent la zone limitée et demandent cette confirmation explicite.</p> : null}
              {preview.data.exclusions.length ? <ul>{preview.data.exclusions.map(exclusion => <li key={exclusion.workOrderId}>{exclusion.workOrderId} : {exclusion.reason}</li>)}</ul> : null}
              {preview.data.neighborEffects.length ? <ul>{preview.data.neighborEffects.map(effect => <li key={`${effect.operationId}-${effect.kind}-${effect.detail}`}>{effect.kind} · {effect.operationId} : {effect.detail}</li>)}</ul> : null}
              <div className="table-scroll"><table>
                <caption>Différence de charge et indicateurs de la prévisualisation</caption>
                <thead><tr><th>Mesure</th><th>Avant</th><th>Après</th><th>Écart signé et sens</th></tr></thead>
                <tbody>
                  {([
                    ['ofIncomplets', 'OF incomplets', 'count'],
                    ['retardCumuleSeconds', 'Retard cumulé', 'seconds'],
                    ['retardMaxSeconds', 'Retard maximal', 'seconds'],
                    ['operationsDeplacees', 'Opérations déplacées', 'count'],
                    ['decalageAbsoluSeconds', 'Décalages absolus', 'seconds'],
                    ['setupSeconds', 'Durée des réglages', 'seconds'],
                  ] as const).map(([key, label, unit]) => <tr key={key}>
                    <th>{label}</th>
                    <td>{unit === 'seconds' ? formatScenarioSeconds(preview.data.indicators.before[key]) : preview.data.indicators.before[key]}</td>
                    <td>{unit === 'seconds' ? formatScenarioSeconds(preview.data.indicators.after[key]) : preview.data.indicators.after[key]}</td>
                    <td>{formatScenarioDelta(preview.data.indicators.delta[key], null, unit)}</td>
                  </tr>)}
                  {[...new Set([...Object.keys(preview.data.indicators.before.chargeParSlot), ...Object.keys(preview.data.indicators.after.chargeParSlot)])].sort().map(slotId => <tr key={slotId}>
                    <th>Charge {slotId}</th>
                    <td>{formatScenarioSeconds(preview.data.indicators.before.chargeParSlot[slotId] ?? 0)}</td>
                    <td>{formatScenarioSeconds(preview.data.indicators.after.chargeParSlot[slotId] ?? 0)}</td>
                    <td>{formatScenarioDelta(preview.data.indicators.delta.chargeParSlot[slotId], null, 'seconds')}</td>
                  </tr>)}
                </tbody>
              </table></div>
              <label>Motif de l’engagement<input value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} data-testid="apply-reason" /></label>
              <label className="inline"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} data-testid="apply-confirm-check" />Je confirme exactement cette sélection, ce profil et cette version de référence.</label>
              <button type="button" onClick={() => void applyScenario()} disabled={busy || !access.allowed || !reason.trim() || !token} data-testid="apply-confirm">Confirmer l’application</button>
            </div>
          ) : <p className="empty">Toute modification de sélection, de profil ou de référence invalide la prévisualisation.</p>}
          {!access.allowed ? <p className="permissions" data-testid="apply-refusal">{APPLICATION_REFUSAL_LABELS[access.reason ?? 'PREVIEW']}</p> : null}
          {remainingIds.length > 0 ? <button type="button" onClick={proposeRemainder} data-testid="apply-remainder">Préparer une variante pour le reliquat ({remainingIds.length} OF)</button> : null}
        </section>
      ) : null}

      <ScenarioHistory
        sectionId={sectionId}
        token={token}
        currentVersion={projection.version}
        permissions={permissions}
        onChanged={async () => { await Promise.all([refreshScenarios(), onRefreshPlan()]) }}
      />
    </div>
  )
}
