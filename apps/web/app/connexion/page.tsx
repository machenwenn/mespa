import Link from 'next/link'
import { redirect } from 'next/navigation'

import { installationAMorcer } from '@mespa/persistence'

import { AuthPage } from '@/components/auth-form'
import { getPool } from '@/lib/db'
import { lireSessionServeur } from '@/lib/session-server'

export const dynamic = 'force-dynamic'

export default async function Page() {
  if (await installationAMorcer(getPool())) redirect('/amorcage')
  if (await lireSessionServeur()) redirect('/administration')
  return (
    <>
      <AuthPage mode="login" />
      <p className="auth-help">Premier lancement ? <Link href="/amorcage">Vérifier l’amorçage local</Link>.</p>
    </>
  )
}
