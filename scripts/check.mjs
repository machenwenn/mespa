// Vérifier les liens locaux, les dépendances des tâches et les références de recette.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(join(root, file), 'utf8')
function walk(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap(item => {
      const file = join(dir, item.name)
      return item.isDirectory() ? walk(file) : file.endsWith('.md') ? [file] : []
    })
}
const docs = ['README.md', 'AGENTS.md', ...walk('docs'), ...walk('.github')]
let links = 0
for (const file of docs) {
  const content = read(file)
  assert.ok(content.trim() && !content.includes('�'), file)
  assert.equal((content.match(/^```/gm) ?? []).length % 2, 0, file)
  for (const [, url] of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    if (/^https:\/\//.test(url)) continue
    const path = resolve(root, dirname(file), decodeURIComponent(url.split('#')[0]))
    assert.ok(!relative(root, path).startsWith('..') && statSync(path).isFile(), file + ' → ' + url)
    links++
  }
}
const rows = read('docs/plan.md').split('\n').filter(line => /^\| MES-\d{3} \|/.test(line))
const tasks = new Set()
const cases = new Set([...read('docs/recette/README.md').matchAll(/^\| ([A-Z]+-\d{2}) \|/gm)].map(m => m[1]))
assert.ok(rows.length >= 17 && cases.size >= 20)
for (const row of rows) {
  const [, id, deps, , proof] = row.split('|').map(v => v.trim())
  assert.ok(!tasks.has(id), id)
  for (const dep of deps.split(', ')) assert.ok(dep === '—' || tasks.has(dep), id + ' → ' + dep)
  for (const code of proof.match(/[A-Z]+-\d{2}\b/g) ?? []) assert.ok(cases.has(code), code)
  tasks.add(id)
}
console.log(docs.length, 'documents,', links, 'liens locaux,', tasks.size, 'tâches et', cases.size, 'cas vérifiés.')
