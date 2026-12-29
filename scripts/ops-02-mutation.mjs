#!/usr/bin/env node
import pg from 'pg'

import { actorAndSection, moveWithWorkerStopped } from './ops-02-verify.mjs'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
try {
  const actor = await actorAndSection(pool)
  const result = await moveWithWorkerStopped(pool, actor)
  console.log(JSON.stringify({ mutationCompleted: result.moved, move: result }))
  if (!result.moved) process.exitCode = 2
} catch (error) {
  console.error(`Mutation refusée explicitement: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await pool.end().catch(() => {})
}
