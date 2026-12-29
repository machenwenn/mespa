// Runner de migrations réversible de développement (MES-001).
// Usage : node scripts/migrate.mjs up [version_cible]|down|status
// Les migrations vivent dans infra/migrations sous la forme NNNN_nom.up.sql / NNNN_nom.down.sql.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import pg from 'pg'

const racine = fileURLToPath(new URL('..', import.meta.url))
const dossierMigrations = join(racine, 'infra', 'migrations')
const urlConnexion = process.env.DATABASE_URL ?? 'postgres://mespa:mespa@localhost:5432/mespa'

const TABLE_SUIVI = 'mespa_migration'

function decouvreMigrations() {
  const entrees = readdirSync(dossierMigrations).filter(nom => nom.endsWith('.up.sql')).sort()
  return entrees.map(nom => {
    const version = nom.replace(/\.up\.sql$/, '')
    return {
      version,
      up: join(dossierMigrations, nom),
      down: join(dossierMigrations, `${version}.down.sql`),
    }
  })
}

async function migrationsAppliquees(client) {
  const resultat = await client.query(`SELECT version FROM ${TABLE_SUIVI} ORDER BY version`)
  return resultat.rows.map(ligne => ligne.version)
}

async function assureTableSuivi(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS ${TABLE_SUIVI} (
      version TEXT PRIMARY KEY,
      appliquee_le TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
  )
}

async function applique(client, migration) {
  const sql = readFileSync(migration.up, 'utf8')
  await client.query('BEGIN')
  try {
    await client.query(sql)
    await client.query(`INSERT INTO ${TABLE_SUIVI} (version) VALUES ($1)`, [migration.version])
    await client.query('COMMIT')
    console.log(`migration ${migration.version} appliquée`)
  } catch (erreur) {
    await client.query('ROLLBACK')
    throw erreur
  }
}

async function retire(client, migration) {
  const sql = readFileSync(migration.down, 'utf8')
  await client.query('BEGIN')
  try {
    await client.query(sql)
    await client.query(`DELETE FROM ${TABLE_SUIVI} WHERE version = $1`, [migration.version])
    await client.query('COMMIT')
    console.log(`migration ${migration.version} annulée (retour arrière)`)
  } catch (erreur) {
    await client.query('ROLLBACK')
    throw erreur
  }
}

async function main() {
  const commande = process.argv[2] ?? 'status'
  const cible = process.argv[3]
  if (!['up', 'down', 'status'].includes(commande) || (cible !== undefined && commande !== 'up')) {
    console.error('usage : node scripts/migrate.mjs up [version_cible]|down|status')
    process.exit(2)
  }

  const migrations = decouvreMigrations()
  if (cible !== undefined && !migrations.some(migration => migration.version === cible)) {
    throw new Error(`migration cible inconnue : ${cible}`)
  }
  const client = new pg.Client({ connectionString: urlConnexion })
  await client.connect()
  try {
    await assureTableSuivi(client)
    const appliquees = new Set(await migrationsAppliquees(client))

    if (commande === 'status') {
      for (const migration of migrations) {
        console.log(`${appliquees.has(migration.version) ? 'appliquée' : 'en attente'} : ${migration.version}`)
      }
    } else if (commande === 'up') {
      const cibles = cible === undefined ? migrations : migrations.filter(migration => migration.version <= cible)
      for (const migration of cibles) {
        if (!appliquees.has(migration.version)) await applique(client, migration)
      }
      if (cibles.every(m => appliquees.has(m.version))) console.log('base déjà à jour')
    } else {
      const aRetirer = [...appliquees].sort().reverse()
      if (aRetirer.length === 0) {
        console.log('aucune migration à annuler')
      } else {
        const version = aRetirer[0]
        const migration = migrations.find(m => m.version === version)
        if (!migration) throw new Error(`fichier down introuvable pour ${version}`)
        await retire(client, migration)
      }
    }
  } finally {
    await client.end()
  }
}

main().catch(erreur => {
  console.error('échec des migrations :', erreur.message)
  process.exit(1)
})
