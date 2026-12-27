import type { NextConfig } from 'next'

// Télémétrie Next désactivée via NEXT_TELEMETRY_DISABLED=1 (voir infra/.env.example) :
// aucune donnée ne sort du site (ADR 0016).
// transpilePackages : les paquets workspace exposent leurs sources TypeScript
// avec des imports ESM en `.js` ; Next doit les transpiler lui-même.
const nextConfig: NextConfig = {
  transpilePackages: [
    '@mespa/application',
    '@mespa/contracts',
    '@mespa/domain',
    '@mespa/persistence',
  ],
}

export default nextConfig
