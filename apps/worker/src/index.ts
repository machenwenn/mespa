// Point d'entrée du worker MESPA : boucle de battement avec arrêt propre.
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'

import { enregistreBattement, sonde } from './bdd.js'
import { parseConfig } from './config.js'

async function uneIteration(client: Client, workerId: string, logger: (message: string) => void): Promise<void> {
  await sonde(client)
  const ok = await enregistreBattement(client, workerId)
  logger(ok ? 'sonde ok, battement enregistré' : 'sonde ok, table worker_heartbeat absente (migration 0001 non appliquée)')
}

export async function main(): Promise<void> {
  const config = parseConfig(process.env)
  const client = new Client({ connectionString: config.databaseUrl })
  let arrete = false

  const arret = (signal: string) => {
    console.log(`signal ${signal} reçu, arrêt du worker`)
    arrete = true
  }
  process.on('SIGTERM', () => arret('SIGTERM'))
  process.on('SIGINT', () => arret('SIGINT'))

  await client.connect()
  console.log(`worker « ${config.workerId} » démarré (intervalle ${config.intervalMs} ms)`)

  while (!arrete) {
    await uneIteration(client, config.workerId, console.log)
    if (config.once || arrete) break
    await new Promise(resolve => setTimeout(resolve, config.intervalMs))
  }

  await client.end()
  console.log('worker arrêté proprement')
}

const entree = process.argv[1] ? realpathSync(resolve(process.argv[1])) : ''
if (entree && fileURLToPath(import.meta.url) === entree) {
  main().catch(erreur => {
    console.error('arrêt du worker sur erreur :', erreur)
    process.exitCode = 1
  })
}
