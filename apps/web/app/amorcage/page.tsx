import { redirect } from 'next/navigation'

import { AuthPage } from '@/components/auth-form'
import { installationAMorcer } from '@mespa/persistence'
import { getPool } from '@/lib/db'
import { lireSessionServeur } from '@/lib/session-server'

export const dynamic = 'force-dynamic'

export default async function Page() {
  if (!await installationAMorcer(getPool())) redirect('/connexion')
  if (await lireSessionServeur()) redirect('/administration')
  return <AuthPage mode="bootstrap" />
}
