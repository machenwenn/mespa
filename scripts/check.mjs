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
const cases = new Set([...read('docs/recette/README.md').matchAll(/^\| ([A-Z][A-Z0-9]*-\d{2}) \|/gm)].map(m => m[1]))
assert.ok(rows.length >= 31 && cases.size >= 39)
for (const row of rows) {
  const [, id, deps, title, proof] = row.split('|').map(v => v.trim())
  assert.ok(!tasks.has(id), id)
  for (const dep of deps.split(', ')) assert.ok(dep === '—' || tasks.has(dep), id + ' → ' + dep)
  for (const code of proof.match(/\b[A-Z][A-Z0-9]*-\d{2}\b/g) ?? []) assert.ok(cases.has(code), code)
  // Une mission du lot 2 doit être navigable depuis le plan et liée à sa recette.
  const number = Number(id.slice(4))
  if (number >= 18 && number <= 31) {
    const file = 'missions/' + id + '.md'
    assert.ok(title.includes('](' + file + ')'), id + ' : fiche absente du plan')
    const mission = read('docs/' + file)
    assert.ok(mission.startsWith('# ' + id + ' '), id + ' : titre incohérent')
    const code = proof.split(' ')[0]
    assert.ok(cases.has(code) && mission.includes(code), id + ' : recette manquante')
    const matrix = read('docs/recette/lot-2.md').split('\n')
    assert.ok(matrix.some(line => line.startsWith('| ' + code + ' |') && line.includes('../' + file)), id + ' : matrice incohérente')
    for (const dep of deps.split(', ')) {
      if (dep !== '—') assert.ok(mission.includes('](' + dep + '.md)'), id + ' : prérequis manquant ' + dep)
    }
  }
  tasks.add(id)
}
for (let n = 1; n <= 31; n++) assert.ok(tasks.has('MES-' + String(n).padStart(3, '0')), 'Mission absente : ' + n)
console.log(docs.length, 'documents,', links, 'liens locaux,', tasks.size, 'tâches et', cases.size, 'cas vérifiés.')
