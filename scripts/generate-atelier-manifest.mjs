import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { generateAtelierManifest } from './atelier-manifest.mjs'

const target = fileURLToPath(new URL('../examples/jeux/atelier-42.manifest.json', import.meta.url))
const manifest = generateAtelierManifest(42)
writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`)
process.stdout.write(`${target}\n${manifest.sha256}\n`)
