// Registre minimal des modules (docs/architecture.md) : nom stable, version, contrat,
// permissions et activation. Un module désactivé conserve ses données.

export interface ModuleRegistration {
  name: string
  version: string
  contractVersion: number
  enabled: boolean
  permissions: string[]
}

export interface RegistryEntry extends ModuleRegistration {
  updatedAt: string
}

export type Compatibility =
  | { ok: true }
  | { ok: false; reason: 'unknown-module' | 'contract-mismatch' | 'disabled' }

/** Vérifie qu'un module enregistré est actif et compatible avec la version de contrat requise. */
export function checkCompatibility(registre: RegistryEntry[], name: string, contractRequis: number): Compatibility {
  const trouve = registre.find(m => m.name === name)
  if (!trouve) return { ok: false, reason: 'unknown-module' }
  if (trouve.contractVersion !== contractRequis) return { ok: false, reason: 'contract-mismatch' }
  if (!trouve.enabled) return { ok: false, reason: 'disabled' }
  return { ok: true }
}

/** Un module désactivé ne traite plus de commandes : ses permissions ne sont plus résolues. */
export function activePermissions(registre: RegistryEntry[]): string[] {
  return registre.filter(m => m.enabled).flatMap(m => m.permissions)
}
