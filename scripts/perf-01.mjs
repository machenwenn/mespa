#!/usr/bin/env node
import { runPerformanceCli } from './perf-02.mjs'

try {
  const result = await runPerformanceCli()
  console.log(JSON.stringify({ status: result.validation.status, reasons: result.validation.reasons, artifacts: result.report.artifacts }, null, 2))
  if (!result.validation.valid) process.exitCode = 2
} catch (error) {
  console.error(`PERF-01/PERF-02 échoué: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
