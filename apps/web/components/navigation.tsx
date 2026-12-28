import Link from 'next/link'

import { lireNavigationUtilisateur, lireUtilisateurActif } from '@mespa/persistence'

import { LogoutButton } from './auth-form'
import { getPool } from '@/lib/db'
import { lireSessionServeur } from '@/lib/session-server'

export async function Navigation() {
  const session = await lireSessionServeur()
  if (!session) return null
  const pool = getPool()
  const user = await lireUtilisateurActif(pool, session.userId)
  if (!user) return null
  const entries = await lireNavigationUtilisateur(pool, session.userId)
  const links = entries.flatMap(entry => {
    const linksForEntry: { href: string; label: string }[] = []
    if (entry.permissions.includes('admin.organization.read')) {
      if (entry.scope.kind === 'global') linksForEntry.push({ href: '/administration?scope=global', label: 'Administration' })
      if (entry.scope.kind === 'site') linksForEntry.push({ href: `/administration?scope=site&site=${entry.scope.refId}`, label: `Site ${entry.label}` })
      if (entry.scope.kind === 'section') linksForEntry.push({ href: `/administration?scope=section&section=${entry.scope.refId}`, label: `Atelier ${entry.label}` })
      if (entry.scope.kind === 'resource') linksForEntry.push({ href: `/administration?scope=resource&resource=${entry.scope.refId}`, label: `Ressource ${entry.label}` })
    }
    if (entry.scope.kind === 'section' && entry.permissions.includes('planning.read')) {
      linksForEntry.push({ href: `/planning/${entry.scope.refId}`, label: `Planning ${entry.label}` })
    }
    return linksForEntry
  })
  return (
    <nav className="navigation" aria-label="Navigation principale">
      <Link href="/">MESPA</Link>
      {links.map(link => <Link key={link.href} href={link.href}>{link.label}</Link>)}
      <span className="spacer" />
      <span>{user.displayName}</span>
      <LogoutButton />
    </nav>
  )
}
