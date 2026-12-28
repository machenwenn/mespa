'use client'

import { ApiError } from './command-form'

export interface WorkforceFormValue {
  setup: number | ''
  startup: number | ''
  run: number | ''
}

export interface RoutingStepForm {
  code: string
  quantityReference: number | ''
  rawTimeSeconds: number | ''
  setupSeconds: number | ''
  startupSeconds: number | ''
  efficiencyRatio: number | ''
  interruptible: boolean | null
  pauseRule: '' | 'AUCUNE' | 'PAUSES_EXCLUES'
  setupKey: string
  slotIds: string[]
  groupIds: string[]
  workforce: Record<string, WorkforceFormValue>
  predecessors: string
}

export interface EditorResource {
  id: string
  label: string
}

export function emptyRoutingStep(pools: { id: string }[]): RoutingStepForm {
  return {
    code: '',
    quantityReference: '',
    rawTimeSeconds: '',
    setupSeconds: '',
    startupSeconds: '',
    efficiencyRatio: '',
    interruptible: null,
    pauseRule: '',
    setupKey: '',
    slotIds: [],
    groupIds: [],
    workforce: Object.fromEntries(pools.map(pool => [pool.id, { setup: '', startup: '', run: '' }])),
    predecessors: '',
  }
}

function requiredNumber(value: number | '', label: string): number {
  if (value === '') throw new ApiError(422, { detail: `${label} est obligatoire, zéro compris` })
  return value
}

export function routingStepsToApi(steps: RoutingStepForm[], unit: string) {
  return steps.map((step, index) => {
    if (!step.code.trim()) throw new ApiError(422, { detail: `Le code de l’opération ${index + 1} est obligatoire` })
    if (step.slotIds.length + step.groupIds.length === 0) throw new ApiError(422, { detail: `${step.code} : au moins un slot ou groupe est requis` })
    if (step.interruptible === null || !step.pauseRule) {
      throw new ApiError(422, { detail: `${step.code} : interruption et règle de pause doivent être choisies` })
    }
    const predecessors = step.predecessors.split(',').map(value => value.trim()).filter(Boolean).map(value => {
      const [code, delay, maxDelay] = value.split(':')
      if (!code || !delay || !/^\d+$/.test(delay) || (maxDelay !== undefined && !/^\d+$/.test(maxDelay))) {
        throw new ApiError(422, { detail: `${step.code} : prédécesseur attendu sous la forme CODE:DELAI_SECONDES[:DELAI_MAX]` })
      }
      return {
        code,
        delaySeconds: Number(delay),
        delayUnit: 'second' as const,
        maxDelaySeconds: maxDelay === undefined ? undefined : Number(maxDelay),
      }
    })
    return {
      code: step.code.trim(),
      position: index + 1,
      quantityReference: requiredNumber(step.quantityReference, `${step.code} : quantité de référence`),
      quantityUnit: unit,
      rawTimeSeconds: requiredNumber(step.rawTimeSeconds, `${step.code} : temps brut`),
      rawTimeUnit: 'second' as const,
      setupSeconds: requiredNumber(step.setupSeconds, `${step.code} : réglage`),
      startupSeconds: requiredNumber(step.startupSeconds, `${step.code} : démarrage`),
      efficiencyRatio: requiredNumber(step.efficiencyRatio, `${step.code} : efficience`),
      efficiencyUnit: 'ratio' as const,
      interruptible: step.interruptible,
      pauseRule: step.pauseRule,
      setupKey: step.setupKey.trim() || undefined,
      slotIds: step.slotIds,
      groupIds: step.groupIds,
      workforce: Object.entries(step.workforce).map(([poolId, value]) => ({
        poolId,
        setup: requiredNumber(value.setup, `${step.code} : effectif de réglage`),
        startup: requiredNumber(value.startup, `${step.code} : effectif de démarrage`),
        run: requiredNumber(value.run, `${step.code} : effectif de marche`),
      })),
      predecessors,
    }
  })
}

export function RoutingEditor({
  steps,
  slots,
  groups,
  pools,
  onChange,
}: {
  steps: RoutingStepForm[]
  slots: EditorResource[]
  groups: { id: string; code: string }[]
  pools: { id: string; code: string }[]
  onChange: (steps: RoutingStepForm[]) => void
}) {
  const update = (index: number, patch: Partial<RoutingStepForm>) => {
    onChange(steps.map((step, current) => current === index ? { ...step, ...patch } : step))
  }
  return (
    <div className="routing-editor">
      {steps.map((step, index) => (
        <fieldset key={index} className="card">
          <legend>Opération {index + 1}</legend>
          <div className="grid">
            <label>
              Code
              <input value={step.code} required onChange={event => update(index, { code: event.target.value })} />
            </label>
            <label>
              Quantité de référence
              <input type="number" min="0" step="any" required value={step.quantityReference} onChange={event => update(index, { quantityReference: event.target.value === '' ? '' : Number(event.target.value) })} />
            </label>
            <label>
              Temps brut (s)
              <input type="number" min="0" step="1" required value={step.rawTimeSeconds} onChange={event => update(index, { rawTimeSeconds: event.target.value === '' ? '' : Number(event.target.value) })} />
            </label>
            <label>
              Réglage (s)
              <input type="number" min="0" step="1" required value={step.setupSeconds} onChange={event => update(index, { setupSeconds: event.target.value === '' ? '' : Number(event.target.value) })} />
            </label>
            <label>
              Démarrage (s)
              <input type="number" min="0" step="1" required value={step.startupSeconds} onChange={event => update(index, { startupSeconds: event.target.value === '' ? '' : Number(event.target.value) })} />
            </label>
            <label>
              Efficience (ratio)
              <input type="number" min="0" step="any" required value={step.efficiencyRatio} onChange={event => update(index, { efficiencyRatio: event.target.value === '' ? '' : Number(event.target.value) })} />
            </label>
            <label>
              Interruptible
              <select aria-label="Interruptible" required value={step.interruptible === null ? '' : String(step.interruptible)} onChange={event => update(index, { interruptible: event.target.value === '' ? null : event.target.value === 'true' })}>
                <option value="">Choisir</option>
                <option value="false">Non</option>
                <option value="true">Oui</option>
              </select>
            </label>
            <label>
              Pauses
              <select aria-label="Pauses" required value={step.pauseRule} onChange={event => update(index, { pauseRule: event.target.value as RoutingStepForm['pauseRule'] })}>
                <option value="">Choisir</option>
                <option value="AUCUNE">Aucune exclusion</option>
                <option value="PAUSES_EXCLUES">Pauses exclues</option>
              </select>
            </label>
            <label>
              Clé de réglage (facultative)
              <input value={step.setupKey} onChange={event => update(index, { setupKey: event.target.value })} />
            </label>
            <label>
              Prédécesseurs : CODE:DELAI[:MAX], séparés par des virgules
              <input value={step.predecessors} onChange={event => update(index, { predecessors: event.target.value })} placeholder="OP-10:0" />
            </label>
          </div>
          <fieldset>
            <legend>Slots éligibles et alternatives</legend>
            {slots.map(slot => (
              <label key={slot.id} className="inline">
                <input
                  type="checkbox"
                  checked={step.slotIds.includes(slot.id)}
                  onChange={event => update(index, {
                    slotIds: event.target.checked ? [...step.slotIds, slot.id] : step.slotIds.filter(id => id !== slot.id),
                  })}
                />
                {slot.label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Groupes d’alternatives résolus par le serveur</legend>
            {groups.length === 0 ? <p>Aucun groupe disponible : les slots peuvent être choisis directement.</p> : null}
            {groups.map(group => (
              <label key={group.id} className="inline">
                <input
                  type="checkbox"
                  checked={step.groupIds.includes(group.id)}
                  onChange={event => update(index, {
                    groupIds: event.target.checked ? [...step.groupIds, group.id] : step.groupIds.filter(id => id !== group.id),
                  })}
                />
                {group.code}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Besoins par phase et par groupe</legend>
            {pools.length === 0 ? <p>Aucun groupe disponible : saisissez d’abord les effectifs de la section.</p> : null}
            {pools.map(pool => {
              const value = step.workforce[pool.id] ?? { setup: '', startup: '', run: '' }
              const updateWorkforce = (patch: Partial<WorkforceFormValue>) => update(index, {
                workforce: { ...step.workforce, [pool.id]: { ...value, ...patch } },
              })
              return (
                <div className="grid" key={pool.id}>
                  <strong>{pool.code}</strong>
                  <label>
                    Réglage
                    <input aria-label={`${step.code} ${pool.code} réglage`} type="number" min="0" step="1" required value={value.setup} onChange={event => updateWorkforce({ setup: event.target.value === '' ? '' : Number(event.target.value) })} />
                  </label>
                  <label>
                    Démarrage
                    <input aria-label={`${step.code} ${pool.code} démarrage`} type="number" min="0" step="1" required value={value.startup} onChange={event => updateWorkforce({ startup: event.target.value === '' ? '' : Number(event.target.value) })} />
                  </label>
                  <label>
                    Marche
                    <input aria-label={`${step.code} ${pool.code} marche`} type="number" min="0" step="1" required value={value.run} onChange={event => updateWorkforce({ run: event.target.value === '' ? '' : Number(event.target.value) })} />
                  </label>
                </div>
              )
            })}
          </fieldset>
          <button type="button" className="secondary" onClick={() => onChange(steps.filter((_, current) => current !== index))}>Retirer cette opération</button>
        </fieldset>
      ))}
      <button type="button" className="secondary" onClick={() => onChange([...steps, emptyRoutingStep(pools)])}>Ajouter une opération</button>
    </div>
  )
}
