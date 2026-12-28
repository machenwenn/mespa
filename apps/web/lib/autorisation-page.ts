import type { ScopeRef } from '@mespa/application'
import { controlerDroitScope, enTransaction } from '@mespa/persistence'

import { getPool } from './db'

export async function exigerPermissionPage(userId: string, permission: string, scope: ScopeRef): Promise<boolean> {
  try {
    await enTransaction(getPool(), client => controlerDroitScope(client, userId, permission, scope))
    return true
  } catch {
    return false
  }
}

export function identifiantValide(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
}
