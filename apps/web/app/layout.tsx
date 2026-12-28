import type { Metadata } from 'next'
import type { ReactNode } from 'react'

import { CsrfProvider } from '@/components/command-form'
import { Navigation } from '@/components/navigation'

import './globals.css'

export const metadata: Metadata = {
  title: 'MESPA — Pilotage local de production',
  description: 'Administration et pilotage de production sur installation locale',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <CsrfProvider>
          <a className="skip-link" href="#contenu">Aller au contenu</a>
          <Navigation />
          <div id="contenu" tabIndex={-1}>{children}</div>
        </CsrfProvider>
      </body>
    </html>
  )
}
