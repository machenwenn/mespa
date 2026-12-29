import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function nextEnvironment(env = process.env) {
  const telemetry = env.NEXT_TELEMETRY_DISABLED
  return {
    ...env,
    NEXT_TELEMETRY_DISABLED: telemetry === undefined || telemetry === '' ? '1' : telemetry,
  }
}

export function launchNext(args, env = process.env) {
  const nextBin = fileURLToPath(new URL('./node_modules/next/dist/bin/next', import.meta.url))
  const child = spawn(process.execPath, [nextBin, ...args], {
    env: nextEnvironment(env),
    stdio: 'inherit',
  })
  child.once('error', error => {
    console.error(`Impossible de lancer Next.js : ${error.message}`)
    process.exitCode = 1
  })
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0)
  })
  return child
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  launchNext(process.argv.slice(2))
}
