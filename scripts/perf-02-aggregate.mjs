#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { PERFORMANCE_TARGETS } from './perf-02.mjs'

export const REQUIRED_CELLS = Object.freeze([
  { profile: 'ATELIER', variant: 'normal', horizonDays: 30 },
  { profile: 'ATELIER', variant: 'sature', horizonDays: 30 },
  { profile: 'CALCUL', variant: 'normal', horizonDays: 30 },
  { profile: 'CALCUL', variant: 'sature', horizonDays: 30 },
  { profile: 'VUE', variant: 'normal', horizonDays: 30 },
  { profile: 'VUE', variant: 'sature', horizonDays: 30 },
  { profile: 'VOLUME', variant: 'normal', horizonDays: 30 },
  { profile: 'VOLUME', variant: 'normal', horizonDays: 90 },
  { profile: 'VOLUME', variant: 'sature', horizonDays: 30 },
  { profile: 'VOLUME', variant: 'sature', horizonDays: 90 },
])

const COVERAGE_KEYS = [
  'browser', 'network', 'api', 'queue', 'model', 'solverSearch',
  'verification', 'engagement', 'sse', 'postgresql', 'heuristic',
]

function applicableTargets(load) {
  return PERFORMANCE_TARGETS.filter(target => {
    if (target.id === 'calculate-1000') return load?.expectedOperations === 1000
    if (target.id === 'gantt-5000') return load?.expectedSegments === 5000
    return true
  })
}

function sameCell(report, cell, sessions, concurrent) {
  return report.profile === cell.profile && report.variant === cell.variant &&
    report.load?.horizonDays === cell.horizonDays && report.load?.sessions === sessions &&
    report.load?.concurrent === concurrent
}

export function aggregatePerformanceReports(reports) {
  const reasons = []
  const failures = []
  const coverage = Object.fromEntries(COVERAGE_KEYS.map(key => [key, false]))
  const executions = []
  const commits = new Set(reports.map(report => report.commit))
  if (reports.length === 0) reasons.push('aucun rapport PERF-02')
  if (reports.length > 0 && (commits.size !== 1 || !/^[0-9a-f]{40}$/.test([...commits][0] ?? ''))) {
    failures.push('les rapports ne partagent pas un commit candidat unique')
  }
  reports.forEach((report, index) => {
    if (report.schema !== 'mespa-performance-report-v1') failures.push(`rapport ${index}: schéma invalide`)
    for (const target of PERFORMANCE_TARGETS) {
      if (report.series?.some(series => series.id === target.id) && !applicableTargets(report.load).some(candidate => candidate.id === target.id)) {
        failures.push(`${report.profile}/${report.variant}: ${target.id} inéligible pour ${report.load?.expectedOperations ?? '?'} opérations et ${report.load?.expectedSegments ?? '?'} segments`)
      }
    }
  })
  for (const cell of REQUIRED_CELLS) {
    for (const sessions of [1, 2]) {
      for (const concurrent of [false, true]) {
        const label = `${cell.profile}/${cell.variant}/${cell.horizonDays}j/sessions=${sessions}/concurrent=${concurrent}`
        const selected = reports.map((report, index) => ({ report, index })).filter(candidate => sameCell(candidate.report, cell, sessions, concurrent))
        if (selected.length === 0) {
          reasons.push(`${label}: exécution absente`)
          continue
        }
        if (cell.profile === 'ATELIER') {
          for (const sectionKey of ['A', 'B']) {
            if (!selected.some(candidate => candidate.report.load?.sectionKey === sectionKey)) {
              reasons.push(`${label}: section ${sectionKey} absente`)
            }
          }
        }
        for (let sessionIndex = 0; sessionIndex < sessions; sessionIndex += 1) {
          if (!selected.some(candidate => (candidate.report.load?.sessionIndex ?? 0) === sessionIndex)) {
            reasons.push(`${label}: session ${sessionIndex} absente`)
          }
        }
        for (const { report, index } of selected) {
          if (cell.profile === 'ATELIER' && (report.load?.profileExpectedOperations !== 500 || report.load?.profileExpectedSegments !== 500)) {
            failures.push(`${label}: cardinalités du profil ATELIER incomplet ou invalides (rapport ${index})`)
          }
          const targets = applicableTargets(report.load)
          const seriesResult = {}
          for (const target of targets) {
            const series = report.series?.find(candidate => candidate.id === target.id)
            if (!series) {
              reasons.push(`${label}: ${target.id} absent (rapport ${index})`)
              continue
            }
            const summary = series.summary ?? {}
            seriesResult[target.id] = {
              count: summary.count ?? 0,
              p95Ms: summary.p95Ms ?? null,
              valid: summary.valid === true,
              targetMet: summary.targetMet === true,
            }
            const invalidAttempts = (summary.errorCount ?? 0) > 0 || (summary.invalidCount ?? 0) > 0 ||
              (summary.timeoutCount ?? 0) > 0 || (summary.conflictCount ?? 0) > 0
            if (invalidAttempts) failures.push(`${label}: ${target.id} essais invalides (rapport ${index})`)
            if ((summary.count ?? 0) < target.minimumSamples) {
              reasons.push(`${label}: ${target.id} échantillon ${summary.count ?? 0}/${target.minimumSamples} (rapport ${index})`)
            } else if (summary.valid !== true && !invalidAttempts) {
              reasons.push(`${label}: ${target.id} essais invalides (rapport ${index})`)
            } else if (summary.valid === true && summary.targetMet !== true) {
              failures.push(`${label}: ${target.id} objectif p95 non démontré (rapport ${index})`)
            }
          }
          for (const key of COVERAGE_KEYS) {
            if (report.coverage?.[key] === true) coverage[key] = true
          }
          executions.push({
            report: index,
            reportPath: report.path ?? null,
            profile: cell.profile,
            variant: cell.variant,
            horizonDays: cell.horizonDays,
            sessions,
            sessionIndex: report.load?.sessionIndex ?? 0,
            sectionKey: report.load?.sectionKey ?? null,
            concurrent,
            series: seriesResult,
          })
        }
      }
    }
  }
  for (const key of COVERAGE_KEYS) {
    if (!coverage[key]) reasons.push(`couverture non démontrée: ${key}`)
  }
  return {
    schema: 'mespa-performance-aggregate-v1',
    mission: 'MES-030',
    case: 'PERF-02',
    commit: commits.size === 1 ? [...commits][0] : null,
    createdAt: new Date().toISOString(),
    status: failures.length > 0 ? 'échoué' : reasons.length > 0 ? 'suspendu' : 'réussi',
    reasons: [...failures, ...reasons],
    coverage,
    requiredCells: REQUIRED_CELLS,
    executions,
    reports: reports.map((report, index) => ({
      index,
      path: report.path ?? null,
      profile: report.profile,
      variant: report.variant,
      load: report.load ?? null,
      series: (report.series ?? []).map(series => series.id),
    })),
  }
}

function rawFiles(directory) {
  const result = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...rawFiles(path))
    else if (entry.name.endsWith('-raw.json')) result.push(path)
  }
  return result
}

function markdown(report) {
  const lines = [
    '# Agrégation PERF-02',
    '',
    `- Commit : ${report.commit ?? 'multiple ou absent'}`,
    `- Verdict : **${report.status}**`,
    `- Exécutions évaluées : ${report.executions.length}`,
    '',
    '| Profil | Variante | Horizon | Section | Sessions | Index | Concurrent | Séries |',
    '|---|---|---:|---|---:|---:|---|---|',
  ]
  for (const execution of report.executions) {
    const series = Object.entries(execution.series).map(([id, value]) => `${id}=${value.count}/${value.p95Ms ?? 'n/a'}ms`).join(', ')
    lines.push(`| ${execution.profile} | ${execution.variant} | ${execution.horizonDays} | ${execution.sectionKey ?? '—'} | ${execution.sessions} | ${execution.sessionIndex} | ${execution.concurrent} | ${series} |`)
  }
  lines.push('', '## Écarts', '', ...report.reasons.map(reason => `- ${reason}`), '')
  return lines.join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const argument = (name, fallback) => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : fallback
  }
  const directory = resolve(argument('--report-dir', 'docs/recette/MES-030-rapports'))
  const output = resolve(argument('--output-dir', directory))
  const reports = rawFiles(directory).sort().map(path => ({ ...JSON.parse(readFileSync(path, 'utf8')), path }))
  const report = aggregatePerformanceReports(reports)
  mkdirSync(output, { recursive: true })
  const base = join(output, `perf-02-aggregate-${(report.commit ?? 'unknown').slice(0, 12)}`)
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  writeFileSync(`${base}.md`, markdown(report), { mode: 0o600 })
  console.log(JSON.stringify({ status: report.status, reasons: report.reasons, artifacts: { raw: `${base}.json`, summary: `${base}.md` } }, null, 2))
  if (report.status !== 'réussi') process.exitCode = 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`Agrégation PERF-02 échouée: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
