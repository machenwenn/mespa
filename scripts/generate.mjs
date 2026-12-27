// Petit jeu industriel reproductible. Les durées et dates sont relatives en secondes.
import { pathToFileURL } from 'node:url'

export function generate(seed = 42, count = 1000) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295 ||
      !Number.isInteger(count) || count < 1 || count > 20000) {
    throw new RangeError('Graine attendue de 0 à 4294967295 et de 1 à 20000 opérations.')
  }
  let state = seed
  const pick = n => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * n)
  }
  const day = 86400
  const hour = 3600
  const horizon = 30 * day
  const cells = Math.min(50, Math.max(1, Math.ceil(count / 400)))
  const pools = []
  const machines = []
  const operations = []
  const orders = []
  for (let c = 0; c < cells; c++) {
    const poolId = 'pool-' + c
    const shifts = []
    for (let d = 0; d < 30; d++) {
      if (d % 7 >= 5) continue
      for (const h of [5, 13]) {
        const start = d * day + h * hour
        shifts.push({ start, end: start + 8 * hour, staff: 2 + pick(2) })
      }
    }
    pools.push({ id: poolId, shifts })
    for (let m = 0; m < 4; m++) {
      const start = (7 + pick(5)) * day + (6 + pick(10)) * hour
      machines.push({ id: 'M' + (4 * c + m), poolId, maintenance: [{ start, end: start + 2 * hour }] })
    }
  }
  while (operations.length < count) {
    const id = 'OF-' + (orders.length + 1)
    const quantity = 10 + pick(91)
    const family = pick(4)
    const due = (2 + pick(28)) * day
    orders.push({ id, quantity, family, due, urgent: pick(20) === 0 })
    let previous = null
    for (let step = 0; step < 4 && operations.length < count; step++) {
      const cell = pick(cells)
      const first = 4 * cell + (step % 2) * 2
      const operationId = id + '-' + (step + 1)
      operations.push({
        id: operationId, orderId: id, predecessorId: previous,
        machineIds: ['M' + first, 'M' + (first + 1)], poolId: 'pool-' + cell,
        setupSeconds: (1 + pick(6)) * 300, runSecondsPerUnit: 15 + pick(61),
        efficiencyPercent: [80, 95, 100, 110][pick(4)],
        setupStaff: 1, runStaff: pick(3) === 0 ? 0 : 1, interruptible: true
      })
      previous = operationId
    }
  }
  return { schema: 'mespa-fixture-v1', seed, origin: '2027-01-11T00:00:00Z',
    timeZone: 'Europe/Paris', horizon, pools, machines, orders, operations }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [seed = '42', count = '1000'] = process.argv.slice(2)
  process.stdout.write(JSON.stringify(generate(Number(seed), Number(count))) + '\n')
}
