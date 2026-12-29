import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const STATUSES = new Set(['réussi', 'échoué', 'non exécuté', 'hors périmètre motivé'])
const HARD_FAILURE_CLASSES = new Set([
  'contrainte-dure',
  'perte-de-donnees',
  'acces-indu',
  'calcul-incorrect',
  'ecrasement-concurrent',
  'double-engagement',
])
const FAILURE_CLASSES = new Set([
  ...HARD_FAILURE_CLASSES,
  'objectif-service',
  'preuve-absente',
  'resultat-non-verifie',
  'reprise-non-demontree',
])
const RESPONSIBLES = {
  'E2E-02': 'Responsable E2E et recetteur lot 2',
  'PERF-02': 'Responsable performance et exploitant du site',
  'OPS-02': 'Exploitant et responsable sécurité',
  'REC-02': 'Recetteur lot 2 et pilote MES-031',
}

export const REC02_REQUIREMENTS = Object.freeze([
  ['GAM-02', 'MES-018', 'Quatre opérations et 39 600 s restituées depuis la gamme figée'],
  ['CHG-02', 'MES-019', '36 000 s de charge réelle transmises jusqu’au worker'],
  ['SNP-02', 'MES-020', 'Photographie serveur reproductible sans gamme client de substitution'],
  ['OPT-04', 'MES-021', 'Créneaux, alternatives, précédences et réglages respectés par CP-SAT'],
  ['HUM-02', 'MES-022', 'Capacités du personnel locales à chaque phase et plage'],
  ['PRI-02', 'MES-023', 'Urgences, stabilité et compromis explicables'],
  ['VER-02', 'MES-024', 'Refus indépendant de toute solution invalide'],
  ['ENG-02', 'MES-025', 'Sélection revalidée et engagée une seule fois'],
  ['ADM-02', 'MES-026', 'Administration locale, rôles et libération sans SQL manuel'],
  ['GNT-02', 'MES-027', 'Translation stricte, conflit, concurrence et reconnexion'],
  ['CMP-02', 'MES-028', 'Comparaison, explication, application et restauration contrôlées'],
  ['E2E-02', 'MES-029', 'Parcours réel multi-navigateurs, calcul, refus et reprise'],
  ['PERF-02', 'MES-030', 'Matrice de charge stricte sur le trajet complet'],
  ['OPS-02', 'MES-030', 'RPO/RTO, WAL, reprise sans double effet et modes dégradés'],
  ['REC-02', 'MES-031', 'Dossier de décision sans preuve manquante masquée'],
].map(([id, mission, requirement]) => ({
  id,
  mission,
  requirement,
  responsible: RESPONSIBLES[id] ?? `Responsable ${mission} et recetteur lot 2`,
  exitCriterion: `Exécuter ${id} avec succès sur le commit candidat et consigner artefact, commande, résultat observable, zéro test ignoré, changements évalués et run CI.`,
})))

function argument(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

function historicalProof(root, mission) {
  const relative = `docs/recette/${mission}-preuve.md`
  const path = join(root, relative)
  if (!existsSync(path)) return { relative, link: `../${mission}-preuve.md`, status: 'absente', commit: null }
  const text = readFileSync(path, 'utf8')
  return {
    relative,
    link: `../${mission}-preuve.md`,
    status: 'présente à rapprocher',
    commit: text.match(/^[^\n]*Commit testé[^\n]*?([0-9a-f]{40})/im)?.[1] ?? null,
  }
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function successfulEvidence(candidate) {
  return Boolean(
    candidate.artifact && candidate.command && candidate.observed && candidate.ciRun &&
    candidate.changes && candidate.changes !== 'Non évalué' && candidate.skipped === 0,
  )
}

export function buildTraceability({ root = ROOT, executions = [], candidateCommit }) {
  if (!/^[0-9a-f]{40}$/.test(candidateCommit ?? '')) throw new Error('commit candidat à 40 caractères hexadécimaux requis')
  if (!Array.isArray(executions)) throw new Error('exécutions REC-02 sous forme de tableau requise')
  const knownIds = new Set(REC02_REQUIREMENTS.map(requirement => requirement.id))
  const byId = new Map()
  for (const execution of executions) {
    const id = execution?.id
    if (!knownIds.has(id)) throw new Error(`${id ?? 'identifiant absent'}: identifiant REC-02 inconnu`)
    if (byId.has(id)) throw new Error(`${id}: doublon d’exécution REC-02 refusé`)
    byId.set(id, execution)
  }
  return REC02_REQUIREMENTS.map(requirement => {
    const execution = byId.get(requirement.id)
    const status = execution?.status ?? 'non exécuté'
    if (!STATUSES.has(status)) throw new Error(`statut REC-02 invalide pour ${requirement.id}`)
    if (execution?.commit && execution.commit !== candidateCommit) {
      throw new Error(`${requirement.id}: exécution liée à un autre commit`)
    }
    if (status === 'réussi' && execution?.commit !== candidateCommit) {
      throw new Error(`${requirement.id}: succès sans exécution sur le commit candidat`)
    }
    const failureClass = nonEmpty(execution?.failureClass)
    if (failureClass && !FAILURE_CLASSES.has(failureClass)) {
      throw new Error(`${requirement.id}: classification d’échec REC-02 invalide`)
    }
    return {
      ...requirement,
      critical: true,
      historical: historicalProof(root, requirement.mission),
      candidate: {
        status,
        commit: execution?.commit ?? null,
        artifact: nonEmpty(execution?.artifact),
        command: nonEmpty(execution?.command),
        observed: nonEmpty(execution?.observed),
        skipped: execution?.skipped ?? null,
        ciRun: nonEmpty(execution?.ciRun),
        changes: nonEmpty(execution?.changes),
        failureClass,
      },
    }
  })
}

export function evaluateRec02(rows) {
  const missing = rows.filter(row => row.critical && (
    row.candidate.status !== 'réussi' || !successfulEvidence(row.candidate)
  ))
  const defects = missing.filter(row => (
    row.candidate.status === 'échoué' && HARD_FAILURE_CLASSES.has(row.candidate.failureClass)
  ))
  if (defects.length > 0) {
    return {
      status: 'défavorable',
      missing,
      reason: `Défaut critique démontré : ${defects.map(row => row.id).join(', ')}`,
    }
  }
  if (missing.length > 0) return { status: 'suspendu', missing, reason: 'Preuves critiques absentes, reprise non démontrée ou objectif de service non atteint' }
  return { status: 'revue humaine à proposer', missing, reason: 'Contrôles techniques conformes ; les décisions du site restent humaines' }
}

export function renderTraceability(rows, candidateCommit) {
  const evaluation = evaluateRec02(rows)
  const lines = [
    '# REC-02 · Traçabilité des exigences',
    '',
    `- Commit candidat : \`${candidateCommit}\``,
    `- Avis technique : **${evaluation.status}** — ${evaluation.reason}`,
    '- Décision de démarrer PIL-01 : **en attente**',
    '- Décision de production : **hors périmètre**',
    '',
    'Les preuves historiques ne sont pas reprises comme exécutions du candidat. « Non exécuté » reste un écart bloquant.',
    'Seuls les défauts métier explicitement classés sont défavorables ; une preuve absente, un résultat non vérifié, une reprise non démontrée ou un objectif de service non atteint maintient la suspension.',
    '',
    '| Cas | Exigence | Preuve historique | Exécution candidate | Changements / rejeu | Artefact et CI |',
    '|---|---|---|---|---|---|',
  ]
  for (const row of rows) {
    const historical = row.historical.status === 'absente'
      ? '**absente**'
      : `[${row.historical.status}](${row.historical.link}) · commit testé: \`${row.historical.commit ?? 'absent'}\``
    const candidate = row.candidate
    const artifact = [
      candidate.artifact ? `[artefact](${candidate.artifact})` : 'artefact absent',
      candidate.ciRun ?? 'CI non exécutée',
      `ignorés: ${candidate.skipped ?? 'non consultés'}`,
    ].join(' · ')
    const observed = candidate.observed ?? 'Aucune exécution candidate consignée'
    const failure = candidate.failureClass ? ` · classe: ${candidate.failureClass}` : ''
    lines.push(`| ${row.id} | ${row.requirement} | ${historical} | **${candidate.status}** · ${observed}${failure} | ${candidate.changes ?? 'Non évalué'} | ${artifact} |`)
  }
  lines.push('', '## Décision préparée', '')
  lines.push('| Dimension | État |')
  lines.push('|---|---|')
  lines.push(`| Aptitude technique | **${evaluation.status}** |`)
  lines.push('| Prérequis matériel et personnes du site | **en attente** |')
  lines.push('| Autorisation de démarrer PIL-01 | **en attente** |')
  lines.push('| Bascule de production | **hors périmètre** |')
  lines.push('', '## Écarts bloquants', '')
  if (evaluation.missing.length === 0) {
    lines.push('- Aucun écart technique bloquant dans la matrice ; la revue humaine reste requise.')
  } else {
    lines.push('', '| Cas | Test ou preuve à compléter | Responsable | Critère de sortie | État observé |', '|---|---|---|---|---|')
    for (const row of evaluation.missing) {
      const observed = row.candidate.observed ?? 'Aucun résultat observable consigné'
      const failure = row.candidate.failureClass ?? 'classification absente'
      lines.push(`| ${row.id} | ${row.requirement} | ${row.responsible} | ${row.exitCriterion} | **${row.candidate.status}** · ${observed} · ${failure} |`)
    }
  }
  lines.push('', 'Aucune signature humaine, mesure de site ou autorisation de production n’est déduite de ce document.', '')
  return lines.join('\n')
}

export function runTraceabilityCli(args = process.argv.slice(2)) {
  const candidateCommit = argument(args, '--commit', process.env.MESPA_TEST_COMMIT ?? '')
  const root = resolve(argument(args, '--root', ROOT))
  const executionsPath = resolve(argument(args, '--executions', join(root, 'docs/recette/bilans/rec-02-executions.json')))
  const executions = existsSync(executionsPath)
    ? JSON.parse(readFileSync(executionsPath, 'utf8')).executions
    : []
  const rows = buildTraceability({ root, executions, candidateCommit })
  const output = resolve(argument(args, '--output', join(root, 'docs/recette/bilans/REC-02-traceabilite.md')))
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, renderTraceability(rows, candidateCommit), { mode: 0o600 })
  return { rows, evaluation: evaluateRec02(rows), output }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = runTraceabilityCli()
    console.log(JSON.stringify({ status: result.evaluation.status, missing: result.evaluation.missing.map(row => row.id), output: result.output }, null, 2))
    if (['défavorable', 'suspendu'].includes(result.evaluation.status)) process.exitCode = 2
  } catch (error) {
    console.error(`Traçabilité REC-02 échouée: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
