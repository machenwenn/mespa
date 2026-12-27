// Branchement navigateur du prototype. Toute la faisabilité passe par les
// fonctions pures de deplacement.ts / clavier.ts : le navigateur n'est qu'un
// point d'entrée, jamais une source de vérité.

import { actionClavier } from './clavier.ts'
import { deplacerOperation } from './deplacement.ts'
import { sceneDemo } from './donnees.ts'
import type { EtatPlan, Segment } from './types.ts'

const HEURE = 3600
const ORIGINE = 6 * HEURE // la fenêtre affichée commence à 6 h
const PX_PAR_SECONDE = 0.04

let etat: EtatPlan = sceneDemo()
let operationSelectionnee = 'OP-1'
let proposition: number | null = null // nouvel instant de début proposé

function heure(s: number): string {
  return `${String(Math.floor(s / HEURE)).padStart(2, '0')} h`
}

function dessiner(svg: SVGSVGElement, segments: Segment[], fantomes: Segment[] = []): void {
  while (svg.firstChild) svg.removeChild(svg.firstChild)
  const hauteurLigne = 40
  const y = (i: number) => 10 + i * hauteurLigne
  const x = (t: number) => (t - ORIGINE) * PX_PAR_SECONDE
  const largeur = (s: Segment) => (s.fin - s.debut) * PX_PAR_SECONDE

  for (const f of etat.fermetures) {
    const barre = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    barre.setAttribute('x', String(x(f.debut)))
    barre.setAttribute('y', '0')
    barre.setAttribute('width', String((f.fin - f.debut) * PX_PAR_SECONDE))
    barre.setAttribute('height', String(hauteurLigne * 2))
    barre.setAttribute('class', 'fermeture')
    svg.appendChild(barre)
  }
  let ligne = 0
  for (const s of segments) {
    const barre = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    barre.setAttribute('x', String(x(s.debut)))
    barre.setAttribute('y', String(y(ligne)))
    barre.setAttribute('width', String(largeur(s)))
    barre.setAttribute('height', '24')
    barre.setAttribute('class', s.operationId === operationSelectionnee ? 'seg op-selectionnee' : 'seg')
    const titre = document.createElementNS('http://www.w3.org/2000/svg', 'title')
    titre.textContent = `${s.operationId} · ${heure(s.debut)} – ${heure(s.fin)} · ${s.ressourceId}`
    barre.appendChild(titre)
    svg.appendChild(barre)
    ligne = (ligne + 1) % 2
  }
  for (const s of fantomes) {
    const barre = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    barre.setAttribute('x', String(x(s.debut)))
    barre.setAttribute('y', String(y(0)))
    barre.setAttribute('width', String(largeur(s)))
    barre.setAttribute('height', '24')
    barre.setAttribute('class', 'proposition')
    svg.appendChild(barre)
  }
}

function fantomes(): Segment[] {
  if (proposition === null) return []
  const resultat = deplacerOperation(etat, { operationId: operationSelectionnee, nouveauDebut: proposition })
  return resultat.ok ? resultat.segments.filter(s => s.operationId === operationSelectionnee) : []
}

function rafraichir(): void {
  dessiner(document.getElementById('avant') as unknown as SVGSVGElement, etat.segments)
  dessiner(document.getElementById('apres') as unknown as SVGSVGElement, etat.segments, fantomes())
}

function appliquerProposition(): void {
  if (proposition === null) return
  const resultat = deplacerOperation(etat, { operationId: operationSelectionnee, nouveauDebut: proposition })
  const zone = document.getElementById('api-resultat') as HTMLPreElement
  zone.textContent = JSON.stringify(resultat.ok
    ? { ok: true, delta: resultat.delta, segments: resultat.segments }
    : resultat, null, 2)
  if (resultat.ok) {
    etat = { ...etat, segments: resultat.segments }
    proposition = null
  }
  rafraichir()
}

const groupe = document.querySelector('.operations') as HTMLElement
for (const bouton of groupe.querySelectorAll('button')) {
  bouton.addEventListener('click', () => {
    operationSelectionnee = bouton.getAttribute('data-op') ?? 'OP-1'
    for (const b of groupe.querySelectorAll('button')) {
      b.setAttribute('aria-checked', String(b === bouton))
    }
    proposition = null
    rafraichir()
  })
}

groupe.addEventListener('keydown', (evenement: KeyboardEvent) => {
  const action = actionClavier({ key: evenement.key, shiftKey: evenement.shiftKey })
  if (action.type === 'deplacer') {
    evenement.preventDefault()
    const premier = etat.segments.filter(s => s.operationId === operationSelectionnee).sort((a, b) => a.debut - b.debut)[0]
    if (premier) proposition = (proposition ?? premier.debut) + action.deltaSecondes
    rafraichir()
  } else if (action.type === 'appliquer') {
    appliquerProposition()
  } else if (action.type === 'annuler') {
    proposition = null
    rafraichir()
  }
})

document.getElementById('api-envoyer')!.addEventListener('click', () => {
  const op = (document.getElementById('api-op') as HTMLInputElement).value
  const debut = Number((document.getElementById('api-debut') as HTMLInputElement).value) * HEURE
  const resultat = deplacerOperation(etat, { operationId: op, nouveauDebut: debut })
  ;(document.getElementById('api-resultat') as HTMLPreElement).textContent = JSON.stringify(resultat.ok
    ? { ok: true, delta: resultat.delta, segments: resultat.segments }
    : resultat, null, 2)
  if (resultat.ok) {
    etat = { ...etat, segments: resultat.segments }
    proposition = null
  }
  rafraichir()
})

rafraichir()
