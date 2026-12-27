import { VERSION } from '../lib/sante'

export default function Page() {
  return (
    <main>
      <h1>MESPA</h1>
      <p>
        Socle de développement en place (MES-001, version {VERSION}). Le planning,
        le solveur et les référentiels arrivent avec les prochaines missions du
        plan.
      </p>
    </main>
  )
}
