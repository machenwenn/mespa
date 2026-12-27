// Construit la version navigateur du prototype : transpile src/*.ts en
// dist/*.js (ES modules) en réécrivant les extensions .ts en .js, via le
// compilateur TypeScript déjà installé à la racine du dépôt.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const srcDir = fileURLToPath(new URL('../src/', import.meta.url))
const outDir = fileURLToPath(new URL('../dist/', import.meta.url))
mkdirSync(outDir, { recursive: true })

for (const fichier of readdirSync(srcDir).filter(f => f.endsWith('.ts'))) {
  const source = readFileSync(srcDir + fichier, 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: fichier,
  }).outputText
  const corrige = js.replace(/\.ts(['"])/g, '.js$1')
  writeFileSync(outDir + fichier.replace(/\.ts$/, '.js'), corrige)
}
console.log('dist/ régénéré depuis src/')
