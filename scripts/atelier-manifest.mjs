import { createHash } from 'node:crypto'

export const ATELIER_ORIGIN = '2027-01-11T00:00:00.000Z'
export const ATELIER_TIMEZONE = 'Europe/Paris'
export const ATELIER_HORIZON_SECONDS = 30 * 86400
export const ATELIER_ID_NAMESPACE = '6f1632d4-92f7-4f6f-9f32-9f32a42e0029'

function localDate(dayIndex) {
  return new Date(Date.UTC(2027, 0, 11 + dayIndex)).toISOString().slice(0, 10)
}

function shiftWindow(dayIndex, startHour, endHour, headcount, poolKey) {
  const startDay = localDate(dayIndex)
  const endDay = localDate(dayIndex + (endHour < startHour ? 1 : 0))
  return {
    poolKey,
    startLocal: `${startDay}T${String(startHour).padStart(2, '0')}:00:00`,
    endLocal: `${endDay}T${String(endHour).padStart(2, '0')}:00:00`,
    headcount,
  }
}

function routingSteps(sectionKey, count) {
  return Array.from({ length: count }, (_, index) => {
    const code = `OP-${(index + 1) * 10}`
    const gam02 = count === 4
    const setupSeconds = !gam02 && index === 0 ? 60 : 0
    const startupSeconds = !gam02 && index === 1 ? 30 : 0
    const predecessors = count === 6 && index < 2
      ? []
      : count === 6 && index === 2
        ? [
            { code: 'OP-10', delaySeconds: 0, delayUnit: 'second' },
            { code: 'OP-20', delaySeconds: 60, delayUnit: 'second', maxDelaySeconds: 7200 },
          ]
        : index === 0
          ? []
          : [{
              code: `OP-${index * 10}`,
              delaySeconds: index === 1 ? 60 : 0,
              delayUnit: 'second',
              ...(index === 2 ? { maxDelaySeconds: 7200 } : {}),
            }]
    return {
      code,
      position: index + 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: gam02 ? [7200, 18000, 3600, 10800][index] : 3600,
      rawTimeUnit: 'second',
      setupSeconds,
      startupSeconds,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      setupKey: `FAMILY-${index % 3}`,
      resourceGroupKey: count === 4 ? `G-${sectionKey}-1` : `G-${sectionKey}-${(index % 3) + 1}`,
      workforcePoolKey: sectionKey === 'A' && index % 5 === 4 ? 'P3' : sectionKey === 'A' ? 'P1' : 'P2',
      workforce: {
        setup: setupSeconds > 0 ? 1 : 0,
        startup: startupSeconds > 0 ? 1 : 0,
        run: 1,
      },
      predecessors,
    }
  })
}

export function generateAtelierManifest(seed = 42, variant = 'normal') {
  if (!Number.isInteger(seed) || seed < 0) throw new RangeError('graine entière positive attendue')
  if (!['normal', 'sature'].includes(variant)) throw new RangeError('variante attendue : normal | sature')
  const sections = ['A', 'B'].map(sectionKey => ({
    key: sectionKey,
    code: `ATELIER-${sectionKey}`,
    name: `Atelier ${sectionKey} ATELIER`,
  }))
  const machines = sections.flatMap(section => Array.from({ length: 6 }, (_, index) => ({
    key: `${section.key}-M${index + 1}`,
    sectionKey: section.key,
    code: `M-${section.key}-${index + 1}`,
    slotLabel: `Slot ${section.key}-${index + 1}`,
    initialSetupKey: 'FAMILY-0',
  })))
  const resourceGroups = sections.flatMap(section => [1, 2, 3].map(groupIndex => ({
    key: `G-${section.key}-${groupIndex}`,
    sectionKey: section.key,
    code: `G-${section.key}-${groupIndex}`,
    machineKeys: [`${section.key}-M${groupIndex * 2 - 1}`, `${section.key}-M${groupIndex * 2}`],
  })))
  const workforcePools = [
    { key: 'P1', ownerSectionKey: 'A', sharedSectionKeys: [], capacities: [8, 5, 2] },
    { key: 'P2', ownerSectionKey: 'B', sharedSectionKeys: [], capacities: [4, 3, 2] },
    { key: 'P3', ownerSectionKey: 'A', sharedSectionKeys: ['B'], capacities: [2, 1, 1] },
  ].map(pool => ({ ...pool, code: pool.key }))
  const shifts = [
    { key: 'MATIN', startHour: 6, endHour: 14 },
    { key: 'APRES_MIDI', startHour: 14, endHour: 22 },
    { key: 'NUIT', startHour: 22, endHour: 6 },
  ]
  const staffingWindows = workforcePools.flatMap(pool => Array.from({ length: 30 }, (_, dayIndex) =>
    shifts.map((shift, shiftIndex) => shiftWindow(
      dayIndex,
      shift.startHour,
      shift.endHour,
      variant === 'sature' ? Math.max(1, pool.capacities[shiftIndex] - 1) : pool.capacities[shiftIndex],
      pool.key,
    )),
  ).flat())
  const maintenances = [
    ['A-M1', '2027-02-07T08:00:00.000Z', '2027-02-07T10:00:00.000Z'],
    ['A-M3', '2027-02-07T12:00:00.000Z', '2027-02-07T14:00:00.000Z'],
    ['A-M5', '2027-02-08T08:00:00.000Z', '2027-02-08T10:00:00.000Z'],
    ['B-M2', '2027-02-08T12:00:00.000Z', '2027-02-08T14:00:00.000Z'],
    ['B-M6', '2027-02-09T08:00:00.000Z', '2027-02-09T10:00:00.000Z'],
  ].map(([machineKey, startAt, endAt], index) => ({
    key: `MAINT-${index + 1}`,
    machineKey,
    kind: 'maintenance',
    startAt,
    endAt: new Date(Date.parse(endAt) + (variant === 'sature' ? 2 * 3600 * 1000 : 0)).toISOString(),
    label: `Maintenance ATELIER ${index + 1}`,
  }))
  const routings = sections.flatMap(section => [4, 5, 6].map(count => ({
    key: `${section.key}-GAM-${count}`,
    sectionKey: section.key,
    articleCode: `ART-${section.key}-${count}`,
    revisionCode: `REV-${section.key}-${count}`,
    routingCode: count === 4 ? 'GAM-02' : `GAM-${section.key}-${count}`,
    operationCount: count,
    steps: routingSteps(section.key, count),
  })))
  const workOrders = sections.flatMap(section => Array.from({ length: 50 }, (_, localIndex) => {
    const globalIndex = section.key === 'A' ? localIndex : localIndex + 50
    const operationCount = localIndex === 0 ? 4 : localIndex === 1 ? 6 : 5
    const urgent = localIndex % 10 === 0
    return {
      key: `OF-${globalIndex + 1}`,
      sectionKey: section.key,
      routingKey: `${section.key}-GAM-${operationCount}`,
      reference: `OF-ATELIER-${String(globalIndex + 1).padStart(3, '0')}`,
      operationCount,
      quantity: 1,
      unit: 'piece',
      dueAt: new Date(Date.parse(ATELIER_ORIGIN) + (20 * 86400 + localIndex * 3600 - (variant === 'sature' ? 2 * 86400 : 0)) * 1000).toISOString(),
      urgent,
      urgency: urgent ? {
        motive: `Urgence fictive ATELIER ${globalIndex + 1}`,
        weight: 5,
        validUntil: '2027-02-10T00:00:00.000Z',
      } : null,
    }
  }))
  const manifest = {
    schema: 'mespa-atelier-v1',
    profile: 'ATELIER',
    generatorVersion: '1.0.0',
    seed,
    origin: ATELIER_ORIGIN,
    timezone: ATELIER_TIMEZONE,
    horizonSeconds: ATELIER_HORIZON_SECONDS,
    idNamespace: ATELIER_ID_NAMESPACE,
    initialPlanStartSeconds: 72 * 3600,
    lockCount: 15,
    sections,
    machines,
    resourceGroups,
    workforcePools,
    shifts,
    staffingWindows,
    maintenances,
    routings,
    workOrders,
  }
  return {
    ...manifest,
    cardinalities: {
      sections: sections.length,
      machines: machines.length,
      workforcePools: workforcePools.length,
      workOrders: workOrders.length,
      operations: workOrders.reduce((total, order) => total + order.operationCount, 0),
      urgentOrders: workOrders.filter(order => order.urgent).length,
      maintenances: maintenances.length,
      locks: manifest.lockCount,
    },
    sha256: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
  }
}
