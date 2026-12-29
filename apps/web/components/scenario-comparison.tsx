'use client'

import {
  calculerIndicateursScenario,
  comparerIndicateursDetaille,
  comparerOperations,
  comparabiliteResultatScenario,
  comparabiliteScenarios,
  contexteScenario,
  lireResultatScenario,
  referenceScenario,
  segmentsActifsScenario,
  segmentsScenarioIso,
  type DifferenceOperationScenario,
  type IndicateursComparaison,
  type PlanSegment,
  type ResultatScenarioLisible,
} from '@mespa/domain'
import type { SimulationView } from '@mespa/contracts'
import { useMemo, useRef, useState, type UIEvent } from 'react'

import { GanttView } from './gantt-view'
import type { GanttProjection, GanttScroll, GanttZoom } from './gantt-types'
import { formatScenarioDelta, formatScenarioSeconds } from './scenario-utils'

interface ScenarioComparisonProps {
  scenarios: SimulationView[]
  baseProjection: GanttProjection
  onSourceOperation: (operationId: string) => void
}

interface PreparedVariant {
  scenario: SimulationView
  result: ResultatScenarioLisible
  indicators: IndicateursComparaison
  differences: DifferenceOperationScenario[]
  delta: ReturnType<typeof comparerIndicateursDetaille>
  projection: GanttProjection
  resultComparable: boolean
  raisons: string[]
}

interface PreparedComparison {
  referenceIndicators: IndicateursComparaison
  referenceProjection: GanttProjection
  variants: PreparedVariant[]
  comparable: boolean
  reasons: string[]
  changedOperationIds: Set<string>
}

function relativeDate(input: NonNullable<SimulationView['input']>, seconds: number | undefined): string {
  return seconds === undefined ? 'non calculée' : new Date(Date.parse(input.referenceDate) + seconds * 1000).toISOString()
}

function projectionScenario(
  scenario: SimulationView,
  base: GanttProjection,
  segments: PlanSegment[],
  result: ResultatScenarioLisible | null,
): GanttProjection {
  const input = scenario.input!
  const context = contexteScenario(input)
  const referenceMs = Date.parse(input.referenceDate)
  const orders = new Map(input.workOrders.map(order => [order.id, order]))
  const operationContexts = new Map(context.operations.map(operation => [operation.id, operation]))
  const positions = new Map<string, number>()
  for (const operation of input.operations) {
    const position = input.operations.filter(candidate => candidate.orderId === operation.orderId).findIndex(candidate => candidate.id === operation.id) + 1
    positions.set(operation.id, position)
  }
  const version = input.sourceRevision?.planVersion ?? base.version
  const isoSegments = segmentsScenarioIso(input, segments)
  const orderByOperation = new Map(input.operations.map(operation => [operation.id, operation.orderId]))
  const unplacedByOperation = new Map((result?.unplaced ?? []).map(entry => [entry.operationId, entry.reasons]))
  return {
    ...base,
    sectionId: scenario.sectionId,
    version,
    etag: `"plan-${version}"`,
    generatedAt: input.referenceDate,
    from: input.referenceDate,
    to: new Date(referenceMs + input.horizonSeconds * 1000).toISOString(),
    referenceAt: input.referenceDate,
    segments: isoSegments.map(segment => ({ ...segment, orderId: orderByOperation.get(segment.operationId) ?? null })),
    operations: input.operations.map(operation => {
      const order = orders.get(operation.orderId)!
      const duration = operationContexts.get(operation.id)?.durationSeconds ?? operation.rawTimeSeconds
      return {
        operationId: operation.id,
        orderId: operation.orderId,
        code: operation.label,
        position: positions.get(operation.id) ?? 1,
        orderState: order.state,
        operationState: operation.completedAt ? 'COMPLETED' : operation.started ? 'IN_PROGRESS' : 'PENDING',
        durationSeconds: duration,
        remainingSeconds: duration,
        placed: segments.some(segment => segment.operationId === operation.id),
        interruptible: operation.interruptible,
        pauseRule: operation.pauseRule ?? 'AUCUNE',
        slotIds: operation.eligibleSlotIds,
        predecessors: operation.predecessors.map(predecessor => ({
          operationId: predecessor.operationId,
          delaySeconds: predecessor.minDelaySeconds,
          completedAt: predecessor.completedAt ?? null,
        })),
      }
    }),
    unplaced: (result?.unplaced ?? []).map(entry => ({
      operationId: entry.operationId,
      orderId: orderByOperation.get(entry.operationId) ?? '',
      reasons: entry.reasons,
    })).filter(entry => entry.orderId),
    diagnostics: (input.diagnostics ?? []).flatMap(diagnostic => diagnostic.orderId ? [{
      code: diagnostic.code,
      orderId: diagnostic.orderId,
      operationId: diagnostic.operationId,
      detail: diagnostic.detail,
    }] : []),
    totalRemainingSeconds: context.operations.reduce((total, operation) => total + operation.durationSeconds, 0),
    nextCursor: undefined,
    zones: { referenceAt: input.referenceDate, ...context.zones },
    operationDetails: input.operations.map(operation => {
      const order = orders.get(operation.orderId)!
      return {
        operationId: operation.id,
        orderId: operation.orderId,
        orderReference: order.externalRef?.number ?? null,
        quantity: order.quantity,
        unit: order.unit,
        dueAt: order.dueDate ?? null,
        startedAt: null,
        completedAt: operation.completedAt ?? null,
        urgency: order.urgency?.declared ?? false,
        segmentCount: segments.filter(segment => segment.operationId === operation.id).length,
        waitingReasons: unplacedByOperation.get(operation.id) ?? [],
        progress: null,
      }
    }),
    permissions: [],
    unplacedTotal: result?.unplaced.length ?? 0,
    unplacedNextCursor: undefined,
    operationComplete: true,
    warnings: [],
    sourceRevision: base.sourceRevision,
  }
}

function prepareComparison(scenarios: SimulationView[], base: GanttProjection): PreparedComparison | null {
  if (scenarios.length !== 2 || scenarios.some(scenario => !scenario.input || !scenario.resultat)) return null
  const firstInput = scenarios[0]!.input!
  const secondInput = scenarios[1]!.input!
  const comparability = comparabiliteScenarios(referenceScenario(firstInput), referenceScenario(secondInput))
  const referenceSegments = segmentsActifsScenario(firstInput)
  const referenceIndicators = calculerIndicateursScenario(firstInput, referenceSegments)
  const referenceProjection = projectionScenario(scenarios[0]!, base, referenceSegments, null)
  const variants: PreparedVariant[] = []
  for (const scenario of scenarios) {
    const result = lireResultatScenario(scenario.resultat!.payload)
    if (!result || !scenario.input) return null
    const indicators = calculerIndicateursScenario(scenario.input, result.segments, referenceSegments)
    const context = contexteScenario(scenario.input)
    const resultComparability = comparabiliteResultatScenario({
      solverStatus: scenario.solverStatus,
      verificationDecision: scenario.verificationDecision,
    })
    variants.push({
      scenario,
      result,
      indicators,
      differences: resultComparability.comparable
        ? comparerOperations(referenceSegments, result.segments, context.operations, context.zones)
        : [],
      delta: comparerIndicateursDetaille(referenceIndicators, indicators),
      projection: projectionScenario(scenario, base, result.segments, result),
      resultComparable: resultComparability.comparable,
      raisons: resultComparability.raisons,
    })
  }
  const changedOperationIds = new Set(variants.flatMap(variant => variant.differences
    .filter(difference => difference.statut !== 'inchang')
    .map(difference => difference.operationId)))
  return {
    referenceIndicators,
    referenceProjection,
    variants,
    comparable: comparability.comparable && variants.every(variant => variant.resultComparable),
    reasons: [
      ...comparability.raisons,
      ...variants.flatMap(variant => variant.raisons.map(raison => `${variant.scenario.label || variant.scenario.simulationId} · ${raison}`)),
    ],
    changedOperationIds,
  }
}

const STATUS_LABELS = {
  ajoute: 'Ajouté',
  retire: 'Retiré',
  deplace: 'Déplacé',
  inchang: 'Inchangé',
  'non-place': 'Non placé',
} as const

function DifferenceTable({ differences, onSourceOperation }: {
  differences: DifferenceOperationScenario[]
  onSourceOperation: (operationId: string) => void
}) {
  return (
    <div className="table-scroll">
      <table>
        <caption>Différences par opération</caption>
        <thead><tr><th>Opération / OF</th><th>État</th><th>Décalage</th><th>Zone</th><th>Segments + / − / =</th><th>Source</th></tr></thead>
        <tbody>{differences.map(difference => (
          <tr key={difference.operationId} data-difference-status={difference.statut} data-operation-id={difference.operationId} data-order-id={difference.orderId ?? ''}>
            <td>{difference.operationId}<br /><small>{difference.orderId ?? 'OF hors photographie'}</small></td>
            <td>{STATUS_LABELS[difference.statut]}</td>
            <td>{formatScenarioSeconds(difference.deltaSeconds, true)}</td>
            <td>{difference.zone ?? 'non calculable'}</td>
            <td>{difference.segmentsAjoutes} / {difference.segmentsRetires} / {difference.segmentsInchanges}</td>
            <td><button type="button" onClick={() => onSourceOperation(difference.operationId)}>Retour à l’OF source</button></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

const INDICATOR_ROWS: {
  key: 'ofIncomplets' | 'ofSansEcheance' | 'retardCumuleSeconds' | 'retardMaxSeconds' | 'ofUrgentsEnRetard' | 'operationsDeplacees' | 'decalageAbsoluSeconds' | 'setupCount' | 'setupSeconds'
  label: string
  unit: 'seconds' | 'count'
  lower: boolean | null
}[] = [
  { key: 'ofIncomplets', label: 'OF incomplets', unit: 'count', lower: true },
  { key: 'ofSansEcheance', label: 'OF sans échéance', unit: 'count', lower: null },
  { key: 'retardCumuleSeconds', label: 'Retard cumulé', unit: 'seconds', lower: true },
  { key: 'retardMaxSeconds', label: 'Retard maximal', unit: 'seconds', lower: true },
  { key: 'ofUrgentsEnRetard', label: 'Urgences en retard', unit: 'count', lower: true },
  { key: 'operationsDeplacees', label: 'Opérations déplacées', unit: 'count', lower: true },
  { key: 'decalageAbsoluSeconds', label: 'Somme des décalages absolus', unit: 'seconds', lower: true },
  { key: 'setupCount', label: 'Nombre de réglages', unit: 'count', lower: true },
  { key: 'setupSeconds', label: 'Durée des réglages', unit: 'seconds', lower: true },
]

function IndicatorsTable({ comparison }: { comparison: PreparedComparison }) {
  return (
    <div className="table-scroll" aria-disabled={!comparison.comparable}>
      <table data-testid="scenario-indicators">
        <caption>Indicateurs recalculés par le domaine · écarts variante − référence</caption>
        <thead><tr><th>Mesure</th><th>Référence engagée</th>{comparison.variants.map(variant => <th key={variant.scenario.simulationId}>{variant.scenario.label || variant.scenario.simulationId}</th>)}</tr></thead>
        <tbody>
          {INDICATOR_ROWS.map(row => (
            <tr key={row.key}>
              <th>{row.label}</th>
              <td>{row.unit === 'seconds' ? formatScenarioSeconds(comparison.referenceIndicators[row.key]) : comparison.referenceIndicators[row.key]}</td>
              {comparison.variants.map(variant => <td key={variant.scenario.simulationId}>
                {variant.resultComparable
                  ? row.unit === 'seconds' ? formatScenarioSeconds(variant.indicators[row.key]) : variant.indicators[row.key]
                  : 'non calculable'}
                <br /><small>{comparison.comparable && variant.resultComparable ? formatScenarioDelta(variant.delta[row.key], row.lower, row.unit) : 'classement désactivé'}</small>
              </td>)}
            </tr>
          ))}
          {(['gelee', 'limitee', 'libre'] as const).map(zone => (
            <tr key={zone}>
              <th>Déplacements · zone {zone}</th>
              <td>{comparison.referenceIndicators.operationsDeplaceesParZone.get(zone) ?? 0}</td>
              {comparison.variants.map(variant => <td key={variant.scenario.simulationId}>
                {variant.resultComparable ? variant.indicators.operationsDeplaceesParZone.get(zone) ?? 0 : 'non calculable'}
                <br /><small>{comparison.comparable && variant.resultComparable ? formatScenarioDelta(variant.delta.operationsDeplaceesParZone[zone], true, 'count') : 'classement désactivé'}</small>
              </td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CapacityTables({ comparison }: { comparison: PreparedComparison }) {
  const slotIds = [...new Set([
    ...comparison.referenceIndicators.chargeParSlot.keys(),
    ...comparison.variants.flatMap(variant => [...variant.indicators.chargeParSlot.keys()]),
  ])].sort()
  const poolIds = [...new Set([
    ...comparison.referenceIndicators.picEffectifParGroupe.keys(),
    ...comparison.variants.flatMap(variant => [...variant.indicators.picEffectifParGroupe.keys()]),
  ])].sort()
  return (
    <div className="scenario-grid">
      <div className="table-scroll">
        <table>
          <caption>Charge machine et capacité ouverte</caption>
          <thead><tr><th>Slot</th><th>Référence</th>{comparison.variants.map(variant => <th key={variant.scenario.simulationId}>{variant.scenario.label}</th>)}</tr></thead>
          <tbody>{slotIds.map(slotId => <tr key={slotId}>
            <th>{slotId}</th>
            <td>{formatScenarioSeconds(comparison.referenceIndicators.chargeParSlot.get(slotId) ?? 0)} · {comparison.referenceIndicators.ratioChargeParSlot.get(slotId) === null || comparison.referenceIndicators.ratioChargeParSlot.get(slotId) === undefined ? 'ratio non calculable' : `${((comparison.referenceIndicators.ratioChargeParSlot.get(slotId) ?? 0) * 100).toFixed(1)} %`}</td>
            {comparison.variants.map(variant => {
              const ratio = variant.indicators.ratioChargeParSlot.get(slotId)
              return <td key={variant.scenario.simulationId}>{variant.resultComparable
                ? <>{formatScenarioSeconds(variant.indicators.chargeParSlot.get(slotId) ?? 0)} · {ratio === null || ratio === undefined ? 'ratio non calculable' : `${(ratio * 100).toFixed(1)} %`}</>
                : 'non calculable'}<br /><small>{comparison.comparable && variant.resultComparable ? formatScenarioDelta(variant.delta.chargeParSlot[slotId], null, 'seconds') : 'classement désactivé'}</small></td>
            })}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="table-scroll">
        <table>
          <caption>Pics humains par groupe</caption>
          <thead><tr><th>Groupe</th><th>Référence</th>{comparison.variants.map(variant => <th key={variant.scenario.simulationId}>{variant.scenario.label}</th>)}</tr></thead>
          <tbody>{poolIds.map(poolId => <tr key={poolId}>
            <th>{poolId}</th><td>{comparison.referenceIndicators.picEffectifParGroupe.get(poolId) ?? 0}</td>
            {comparison.variants.map(variant => <td key={variant.scenario.simulationId}>{variant.resultComparable ? variant.indicators.picEffectifParGroupe.get(poolId) ?? 0 : 'non calculable'}<br /><small>{comparison.comparable && variant.resultComparable ? formatScenarioDelta(variant.delta.picEffectifParGroupe[poolId], null, 'count') : 'classement désactivé'}</small></td>)}
          </tr>)}</tbody>
        </table>
      </div>
    </div>
  )
}

export function ScenarioComparison({ scenarios, baseProjection, onSourceOperation }: ScenarioComparisonProps) {
  const comparison = useMemo(() => prepareComparison(scenarios, baseProjection), [scenarios, baseProjection])
  const [zoom, setZoom] = useState<GanttZoom>('day')
  const [filter, setFilter] = useState('')
  const [differencesOnly, setDifferencesOnly] = useState(false)
  const [scrolls, setScrolls] = useState<GanttScroll[]>([{ top: 0, left: 0 }, { top: 0, left: 0 }, { top: 0, left: 0 }])
  const elements = useRef<{ current: HTMLDivElement | null }[]>([{ current: null }, { current: null }, { current: null }])
  if (scenarios.length < 2) return <p className="empty">Sélectionnez deux variantes pour les comparer à la version engagée.</p>
  if (!comparison) return <p className="error" role="alert">Au moins un résultat est absent ou illisible. Aucun segment de substitution n’est affiché.</p>
  const projections = [comparison.referenceProjection, ...comparison.variants.map(variant => variant.projection)]
  const labels = ['Référence engagée dans la photographie', ...comparison.variants.map(variant => variant.scenario.label || variant.scenario.simulationId)]
  const updateScroll = (index: number, event: UIEvent<HTMLDivElement>) => {
    const next = { top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft }
    setScrolls(current => current.map((scroll, candidate) => comparison.comparable || candidate === index ? next : scroll))
    if (comparison.comparable) {
      for (const [candidate, ref] of elements.current.entries()) {
        const element = ref.current
        if (candidate !== index && element) {
          element.scrollTop = next.top
          element.scrollLeft = next.left
        }
      }
    }
  }
  return (
    <section aria-labelledby="comparison-title" data-testid="scenario-comparison" data-comparable={comparison.comparable}>
      <h2 id="comparison-title">Comparaison synchronisée</h2>
      {!comparison.comparable ? <p className="error" role="alert">Classement global et synchronisation désactivés : {comparison.reasons.join(', ')}.</p> : <p className="success">Axes, filtres et défilement synchronisés sur la même référence.</p>}
      <div className="gantt-toolbar">
        <label>Zoom
          <select value={zoom} onChange={event => setZoom(event.target.value as GanttZoom)} data-testid="comparison-zoom">
            <option value="hour">Heure</option><option value="day">Jour</option><option value="week">Semaine</option>
          </select>
        </label>
        <label>Filtre OF, opération ou machine<input value={filter} onChange={event => setFilter(event.target.value)} data-testid="comparison-filter" /></label>
        <label className="inline"><input type="checkbox" checked={differencesOnly} onChange={event => setDifferencesOnly(event.target.checked)} data-testid="differences-only" />Seules les différences</label>
      </div>
      <div className="scenario-comparison-grid">
        {projections.map((projection, index) => {
          const variant = index > 0 ? comparison.variants[index - 1]! : null
          const changed = index === 0
            ? comparison.changedOperationIds
            : new Set(variant!.differences.filter(difference => difference.statut !== 'inchang').map(difference => difference.operationId))
          const segments = differencesOnly ? projection.segments.filter(segment => changed.has(segment.operationId)) : projection.segments
          const diagnostic = variant && !variant.resultComparable
          return (
            <article key={labels[index]} className="card" data-testid={variant ? `comparison-${variant.scenario.simulationId}` : 'comparison-reference'}>
              <h3>{labels[index]}</h3>
              <p><small>{projection.from} → {projection.to}</small></p>
              {variant ? <p>Solveur : {variant.scenario.solverStatus ?? 'non disponible'} · contrôleur : {variant.scenario.verificationDecision ?? 'non disponible'}</p> : null}
              {diagnostic ? (
                <div data-testid="comparison-diagnostic">
                  <p>Résultat conservé pour diagnostic uniquement. Aucun plan vide, déplacement, indicateur ou classement n’en est déduit.</p>
                  <p>{variant.raisons.join(' · ')}</p>
                  <ul>{variant.result.unplaced.flatMap(entry => entry.reasons.map(reason => <li key={`${entry.operationId}-${reason.code}`}>{entry.operationId} · {reason.code} : {reason.detail}</li>))}</ul>
                  {variant.scenario.resultat?.verification?.violations.map(violation => <p key={`${violation.code}-${violation.entityId}`}>{violation.code} · {violation.entityId} : {violation.detail}</p>)}
                </div>
              ) : (
                <>
                  <GanttView
                    projection={projection}
                    segments={segments}
                    search={filter}
                    zoom={zoom}
                    scroll={scrolls[index] ?? { top: 0, left: 0 }}
                    viewportSize={{ width: 900, height: 240 }}
                    selectedOperationId={null}
                    dragOperationId={null}
                    scrollRef={elements.current[index]!}
                    onScroll={event => updateScroll(index, event)}
                    onPointerMove={() => {}}
                    onPointerUp={() => {}}
                    onPointerCancel={() => {}}
                    onSegmentPointerDown={() => {}}
                    onSegmentKeyDown={() => {}}
                    onSegmentFocus={() => {}}
                    onSegmentClick={onSourceOperation}
                  />
                  {variant ? <DifferenceTable differences={variant.differences} onSourceOperation={onSourceOperation} /> : null}
                </>
              )}
            </article>
          )
        })}
      </div>
      <IndicatorsTable comparison={comparison} />
      <CapacityTables comparison={comparison} />
      <section>
        <h3>Hypothèses et paramètres divergents</h3>
        <div className="table-scroll"><table>
          <thead><tr><th>Scénario</th><th>Profil</th><th>Graine / budget</th><th>Hypothèses</th><th>Différence de photographie</th></tr></thead>
          <tbody>{comparison.variants.map(variant => {
            const input = variant.scenario.input!
            return <tr key={variant.scenario.simulationId}>
              <td>{variant.scenario.label}</td>
              <td>{input.sections[0]?.profileId} · version {input.sections[0]?.profileVersion}</td>
              <td>{input.parameters.seed} / {input.parameters.timeBudgetSeconds} s</td>
              <td>{input.parameters.hypotheses.length === 0 ? 'Aucune' : input.parameters.hypotheses.map(hypothesis => `${hypothesis.kind} : ${hypothesis.label} (${hypothesis.detail})`).join(' · ')}</td>
              <td>{input.scenarioDiff?.changes.length ? input.scenarioDiff.changes.map(change => `${change.path} : ${JSON.stringify(change.before)} → ${JSON.stringify(change.after)}`).join(' · ') : 'Aucune différence déclarée'}</td>
            </tr>
          })}</tbody>
        </table></div>
      </section>
    </section>
  )
}

export function ScenarioExplanation({ scenario }: { scenario: SimulationView }) {
  const result = scenario.resultat ? lireResultatScenario(scenario.resultat.payload) : null
  const [orderId, setOrderId] = useState('')
  if (!scenario.input) return <p className="empty">Photographie illisible : {scenario.inputError ?? 'détail indisponible'}.</p>
  const input = scenario.input
  const selectedOrderId = orderId || result?.orderExplanations[0]?.orderId || input.workOrders[0]?.id || ''
  const explanation = result?.orderExplanations.find(order => order.orderId === selectedOrderId)
  const operations = input.operations.filter(operation => operation.orderId === selectedOrderId)
  const states = result?.operationStates.filter(state => state.orderId === selectedOrderId) ?? []
  const slotLabels = new Map(input.resources.flatMap(resource => resource.slots.map(slot => [slot.id, `${resource.code} / ${slot.label}`] as const)))
  const eligibleSlotIds = [...new Set(operations.flatMap(operation => operation.eligibleSlotIds))]
  const unplaced = result?.unplaced.filter(entry => operations.some(operation => operation.id === entry.operationId)) ?? []
  return (
    <section aria-labelledby="explanation-title" data-testid="scenario-explanation">
      <h3 id="explanation-title">Explication de la décision</h3>
      <label>OF expliqué
        <select value={selectedOrderId} onChange={event => setOrderId(event.target.value)} data-testid="explanation-order">
          {input.workOrders.map(order => <option key={order.id} value={order.id}>{order.externalRef?.number ?? order.id}</option>)}
        </select>
      </label>
      {!result ? <p className="error">Résultat illisible ou refusé : aucune explication de placement n’est inventée.</p> : (
        <>
          <dl>
            <div><dt>Ressources admissibles</dt><dd>{eligibleSlotIds.map(slotId => slotLabels.get(slotId) ?? slotId).join(' · ') || 'aucune ressource éligible déclarée'}</dd></div>
            <div><dt>Première date possible de référence</dt><dd>{relativeDate(input, explanation?.referenceStart)}</dd></div>
            <div><dt>Solution retenue</dt><dd>{states.length ? states.map(state => `${state.operationId} : ${state.slotId ? slotLabels.get(state.slotId) ?? state.slotId : 'non placé'}, ${relativeDate(input, state.firstStart)} → ${relativeDate(input, state.realEnd)}`).join(' · ') : 'aucun état retenu'}</dd></div>
            <div><dt>Écart à la référence</dt><dd>{formatScenarioSeconds(explanation?.referenceGapSeconds, true)}</dd></div>
            <div><dt>Retard</dt><dd>{formatScenarioSeconds(explanation?.tardinessSeconds)} — un retard n’établit pas une impossibilité.</dd></div>
            <div><dt>Contrainte observée</dt><dd>{explanation?.activeConstraint ? `${explanation.activeConstraint.code} : ${explanation.activeConstraint.detail} (${explanation.causeType === 'hypothesis' ? 'hypothèse, cause non démontrée' : 'contrainte vérifiée'})` : 'aucune contrainte active déclarée'}</dd></div>
          </dl>
          {unplaced.length ? <ul>{unplaced.flatMap(entry => entry.reasons.map(reason => <li key={`${entry.operationId}-${reason.code}`}>{entry.operationId} · {reason.code} : {reason.detail}</li>))}</ul> : null}
          <div className="table-scroll"><table>
            <caption>Détail du coût de priorité</caption>
            <thead><tr><th>Critère</th><th>Rang</th><th>Valeur brute</th><th>Normalisée</th><th>Coefficient</th><th>Contribution</th><th>État</th></tr></thead>
            <tbody>{explanation?.criteria.map(criterion => <tr key={criterion.code}>
              <td>{criterion.code}</td><td>{criterion.rank}</td><td>{criterion.rawValue ?? 'absente'} {criterion.unit}</td><td>{criterion.normalizedValue}</td><td>{criterion.coefficient}</td><td>{criterion.contribution}</td><td>{criterion.active ? 'actif' : criterion.missing ? 'donnée manquante' : 'inactif'}</td>
            </tr>)}</tbody>
          </table></div>
          <div className="table-scroll"><table>
            <caption>Objectifs lexicographiques et preuves</caption>
            <thead><tr><th>Niveau / passe / classe</th><th>Objectif</th><th>Valeur</th><th>Référence</th><th>Statut</th><th>Borne</th><th>Écart</th><th>Poids</th></tr></thead>
            <tbody>{result.objective.map((objective, index) => <tr key={`${objective.name}-${objective.pass ?? index}-${objective.class ?? ''}`}>
              <td>{objective.level ?? '…'} / {objective.pass ?? '…'} / {objective.class ?? 'global'}</td><td>{objective.name}</td><td>{objective.value ?? 'non calculable'}</td><td>{objective.referenceValue ?? 'non calculable'}</td><td>{objective.status ?? 'non déclaré'}</td><td>{objective.bound ?? 'non calculable'}</td><td>{objective.optimalityGap ?? 'non calculable'}</td><td>{objective.weight}</td>
            </tr>)}</tbody>
          </table></div>
          <div className="table-scroll"><table>
            <caption>Pénalités de stabilité par opération</caption>
            <thead><tr><th>Opération</th><th>Zone</th><th>Changement</th><th>Décalage</th><th>Réglage slot</th><th>Pénalité totale</th></tr></thead>
            <tbody>{result.stability.filter(stability => stability.orderId === selectedOrderId).map(stability => <tr key={stability.operationId}>
              <td>{stability.operationId}</td><td>{stability.zone}</td><td>{stability.changed ? 'oui' : 'non'}{stability.slotChanged ? ' · slot changé' : ''}</td><td>{formatScenarioSeconds(stability.shiftSeconds)}</td><td>{stability.slotPenalty}</td><td>{stability.totalPenalty}</td>
            </tr>)}</tbody>
          </table></div>
        </>
      )}
      {scenario.solverStatus === 'FEASIBLE' ? <p className="empty">Statut FEASIBLE : une solution existe, mais la limite de temps ou de preuve ne démontre ni optimalité globale ni absence d’autre solution.</p> : null}
      {scenario.solverStatus === 'UNKNOWN' ? <p className="empty">Statut UNKNOWN : la recherche n’a pas conclu. Cela ne démontre pas l’absence de solution.</p> : null}
      {scenario.solverStatus === 'INFEASIBLE' ? <p className="empty">Statut INFEASIBLE : le modèle déclare une impossibilité ; le détail ci-dessous reste distinct du contrôleur indépendant.</p> : null}
      {result && result.unsupportedConstraints.length > 0 ? <p className="error">Contraintes non suivies : {result.unsupportedConstraints.join(', ')}.</p> : null}
      {scenario.resultat?.verification ? (
        <div data-testid="verification-detail">
          <p>Contrôleur : <strong>{scenario.resultat.verification.decision}</strong> · validité physique {scenario.resultat.verification.physicalValid ? 'oui' : 'non'} · complet {scenario.resultat.verification.complete ? 'oui' : 'non'} · candidat {scenario.resultat.verification.engagementCandidate ? 'oui' : 'non'} · optimalité certifiée par le contrôleur : non.</p>
          <ul>{scenario.resultat.verification.violations.map(violation => <li key={`${violation.code}-${violation.entityId}`}>{violation.code} · {violation.entityId} : {violation.detail}</li>)}</ul>
        </div>
      ) : <p className="empty">Aucune preuve de contrôleur disponible.</p>}
    </section>
  )
}
