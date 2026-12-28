import Link from 'next/link'
import { redirect } from 'next/navigation'

import { installationAMorcer, lireNavigationUtilisateur, lireUtilisateurActif } from '@mespa/persistence'

import { getPool } from '@/lib/db'
import { lireSessionServeur } from '@/lib/session-server'

export const dynamic = 'force-dynamic'

export default async function Page() {
  const pool = getPool()
  if (await installationAMorcer(pool)) redirect('/amorcage')
  const session = await lireSessionServeur()
  if (!session) redirect('/connexion')
  const user = await lireUtilisateurActif(pool, session.userId)
  if (!user) redirect('/connexion')
  const entries = await lireNavigationUtilisateur(pool, session.userId)
  const links = entries.flatMap(entry => {
    const result: { href: string; label: string }[] = []
    if (entry.permissions.includes('admin.organization.read')) {
      const scope = entry.scope.kind === 'global' ? 'global' : entry.scope.kind === 'site' ? 'site' : entry.scope.kind === 'section' ? 'section' : entry.scope.kind === 'resource' ? 'resource' : null
      if (scope) {
        const query = scope === 'global' ? 'scope=global' : `scope=${scope}&${scope}=${entry.scope.refId}`
        result.push({ href: `/administration?${query}`, label: `Administration — ${entry.label}` })
      }
    }
    if (entry.scope.kind === 'section' && entry.permissions.includes('planning.read')) {
      result.push({ href: `/planning/${entry.scope.refId}`, label: `Planning — ${entry.label}` })
    }
    return result
  })
  return (
    <main>
      <h1>Pilotage local de production</h1>
      <p>Bonjour {user.displayName}. Choisissez un périmètre autorisé ; aucune donnée d’un autre site ou atelier n’est exposée.</p>
      {links.length > 0 ? (
        <ul className="home-links">
          {links.map(link => <li key={link.href}><Link href={link.href}>{link.label}</Link></li>)}
        </ul>
      ) : (
        <p className="empty">Aucun écran ne vous est actuellement autorisé. Contactez un administrateur global pour obtenir un rôle et une portée.</p>
      )}
    </main>
  )
}
