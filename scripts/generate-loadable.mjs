import { generate } from './generate.mjs'

const COUNTS = { CALCUL: 1000, VUE: 5000, VOLUME: 20000 }
const ORIGIN = '2027-01-11T00:00:00.000Z'
const DAY = 86400
const HOUR = 3600

function numericCompare(left, right) {
  return left.localeCompare(right, 'en', { numeric: true })
}

function calendarExceptions(horizonDays, saturated) {
  const exceptions = []
  for (let day = 0; day < horizonDays; day += 1) {
    if (day % 7 >= 5 || day >= horizonDays - 2) continue
    if ((saturated ? day % 3 === 0 : day % 7 === 2)) {
      const start = day * DAY + (8 + day % 5) * HOUR
      exceptions.push({
        id: `panne-${day}`,
        kind: 'maintenance',
        start,
        end: start + (saturated ? 4 : 2) * HOUR,
        label: `Panne fictive ${day}`,
      })
    }
  }
  return exceptions
}

export function generateLoadableProfile(profile, variant = 'normal', seed = 42, options = {}) {
  if (!Object.hasOwn(COUNTS, profile)) throw new RangeError('profil chargeable attendu : CALCUL | VUE | VOLUME')
  if (!['normal', 'sature'].includes(variant)) throw new RangeError('variante attendue : normal | sature')
  const horizonDays = options.horizonDays ?? 30
  if (![30, 90].includes(horizonDays)) throw new RangeError('horizon attendu : 30 ou 90 jours')
  if (profile !== 'VOLUME' && horizonDays !== 30) throw new RangeError(`${profile} est défini sur 30 jours`)
  const count = COUNTS[profile]
  const full = generate(seed, profile === 'VUE' ? 20000 : count)
  const base = profile === 'VUE'
    ? { ...full, orders: full.orders.slice(0, 1250), operations: full.operations.slice(0, 5000) }
    : full
  if (base.operations.length !== count) throw new Error(`cardinalité ${profile} invalide`)
  const saturated = variant === 'sature'
  const sectionId = 'section-charge'
  const cells = [...new Set(base.machines.map(machine => machine.poolId))].sort(numericCompare)
  const machinesByCell = new Map(cells.map(cell => [
    cell,
    base.machines.filter(machine => machine.poolId === cell).sort((left, right) => numericCompare(left.id, right.id)),
  ]))
  const cellByOrder = new Map(base.orders.map((order, index) => [order.id, cells[index % cells.length]]))
  const resourceGroups = cells.flatMap(cell => [0, 1].map(parity => ({
    id: `groupe-${cell}-${parity}`,
    cell,
    machineIds: machinesByCell.get(cell).slice(parity * 2, parity * 2 + 2).map(machine => machine.id),
  })))
  const routings = cells.flatMap(cell => [0, 1, 2, 3].map(family => ({
    id: `gamme-${cell}-${family}`,
    cell,
    family,
    articleCode: `ART-${cell}-${family}`,
    revisionCode: `REV-${cell}-${family}`,
    routingCode: `GAM-${cell}-${family}`,
    steps: Array.from({ length: 4 }, (_, step) => ({
      code: `OP-${(step + 1) * 10}`,
      position: step + 1,
      quantityReference: 10,
      quantityUnit: 'piece',
      rawTimeSeconds: 600 + family * 60 + step * 30,
      rawTimeUnit: 'second',
      setupSeconds: 300 * (1 + (family + step) % 6),
      startupSeconds: step === 1 ? 60 : 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      setupKey: `famille-${family}`,
      resourceGroupId: `groupe-${cell}-${step % 2}`,
      workforcePoolId: cell,
      workforce: { setup: 1, startup: step === 1 ? 1 : 0, run: 1 },
      predecessors: step === 0 ? [] : [{
        code: `OP-${step * 10}`,
        delaySeconds: 0,
        delayUnit: 'second',
      }],
    })),
  })))
  const routingByKey = new Map(routings.map(routing => [`${routing.cell}:${routing.family}`, routing]))
  const groupById = new Map(resourceGroups.map(group => [group.id, group]))
  const workOrders = base.orders.map(order => {
    const cell = cellByOrder.get(order.id)
    const routing = routingByKey.get(`${cell}:${order.family}`)
    const urgent = order.urgent || (saturated && order.family === 0)
    return {
      id: order.id,
      sectionId,
      routingId: routing.id,
      externalRef: { source: 'PERF-FICTIF', number: order.id, observedAt: ORIGIN },
      quantity: order.quantity,
      unit: 'piece',
      dueOffsetSeconds: Math.max(0, order.due - (saturated ? 2 * DAY : 0)),
      urgent,
      urgentMotive: urgent ? 'Urgence fictive de charge' : undefined,
      createdOffsetSeconds: 0,
    }
  })
  const orderById = new Map(base.orders.map(order => [order.id, order]))
  const operations = base.operations.map(operation => {
    const order = orderById.get(operation.orderId)
    const cell = cellByOrder.get(operation.orderId)
    const routing = routingByKey.get(`${cell}:${order.family}`)
    const stepIndex = Number(operation.id.slice(operation.id.lastIndexOf('-') + 1)) - 1
    const step = routing.steps[stepIndex]
    const group = groupById.get(step.resourceGroupId)
    return {
      id: operation.id,
      orderId: operation.orderId,
      routingId: routing.id,
      routingStepCode: step.code,
      predecessorId: operation.predecessorId ?? undefined,
      slotIds: group.machineIds.map(machineId => `slot-${machineId}`),
      poolId: cell,
      setupKey: step.setupKey,
      setupSeconds: step.setupSeconds,
      runSecondsPerUnit: step.rawTimeSeconds,
      quantityReference: step.quantityReference,
      efficiencyPercent: 100,
      interruptible: step.interruptible,
      workforceSetup: step.workforce.setup,
      workforceRun: step.workforce.run,
      earliestOffsetSeconds: 0,
    }
  })
  return {
    schema: 'mespa-performance-load-v1',
    generatorVersion: '1.1.0',
    profile,
    profil: variant,
    seed,
    origin: ORIGIN,
    timeZone: 'Europe/Paris',
    horizonSeconds: horizonDays * DAY,
    site: { id: 'site-charge' },
    sections: [{ id: sectionId, code: `CHARGE-${profile}`, name: `Charge fictive ${profile}` }],
    calendars: [{
      id: 'calendrier-charge',
      sectionId,
      cycles: [{
        label: 'Deux quarts',
        shifts: [
          { daysOfWeek: [1, 2, 3, 4, 5], startLocal: '06:00', endLocal: '14:00' },
          { daysOfWeek: [1, 2, 3, 4, 5], startLocal: '14:00', endLocal: '22:00' },
        ],
      }],
      exceptions: calendarExceptions(horizonDays, saturated),
    }],
    resources: base.machines.map(machine => ({
      id: machine.id,
      code: machine.id,
      sectionId,
      slotId: `slot-${machine.id}`,
      maintenance: machine.maintenance,
    })),
    resourceGroups,
    workforcePools: cells.map(cell => ({
      id: cell,
      sectionId,
      windows: Array.from({ length: horizonDays }, (_, day) => day).flatMap(day =>
        day % 7 >= 5 ? [] : [5, 13].map(hour => ({
          start: day * DAY + hour * HOUR,
          end: day * DAY + (hour + 8) * HOUR,
          headcount: saturated ? 3 : 4,
        })),
      ),
    })),
    routings,
    workOrders,
    operations,
  }
}
