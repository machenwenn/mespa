import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { generatePerformanceProfile, PROFILS, PROFILS_CHARGE } from './generate-v2.mjs'

function manifestOf(generated) {
  return {
    schema: generated.schema,
    profile: generated.profile,
    variant: generated.variant,
    seed: generated.seed,
    horizonDays: generated.horizonDays,
    generatorVersion: generated.generatorVersion,
    cardinalities: generated.cardinalities,
    sha256: generated.sha256,
  }
}

const profiles = PROFILS_CHARGE.flatMap(profile => PROFILS.map(variant =>
  manifestOf(generatePerformanceProfile(profile, variant, 42)),
))
for (const variant of PROFILS) {
  profiles.push(manifestOf(generatePerformanceProfile('VOLUME', variant, 42, { horizonDays: 90 })))
}
const target = fileURLToPath(new URL('../examples/jeux/performance-42.manifest.json', import.meta.url))
writeFileSync(target, `${JSON.stringify({ schema: 'mespa-performance-manifest-v1', seed: 42, profiles }, null, 2)}\n`)
process.stdout.write(`${target}\n${profiles.length} profils\n`)
