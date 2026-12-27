// Calendriers : cycles, quarts, exceptions et fuseau du site (REQ-CAL-001, REQ-CAP-001, CAL-01).
// Plages ouvertes en UTC, bornes [début, fin[. Les exceptions datées priment sur le cycle.
// La fermeture et la maintenance se soustraient une seule fois (union des indisponibilités).

export interface LocalTime {
  year: number
  month: number // 1-12
  day: number
  hour: number
  minute: number
}

export interface Shift {
  daysOfWeek: number[] // 1 = lundi … 7 = dimanche
  startLocal: string // "HH:MM"
  endLocal: string
}

export interface Cycle {
  id: string
  shifts: Shift[]
}

export interface CalendarException {
  id: string
  kind: 'closure' | 'maintenance'
  startUtcMs: number
  endUtcMs: number
}

export interface Window {
  startUtcMs: number
  endUtcMs: number
}

/** Décalage du fuseau (en ms) à un instant UTC donné, résolu via Intl. */
export function offsetFuseau(tz: string, utcMs: number): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = Object.fromEntries(dtf.formatToParts(utcMs).map(p => [p.type, p.value]))
  const asUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  )
  return asUtc - utcMs
}

export type LocalResolution =
  | { ok: true; utcMs: number }
  | { ok: false; reason: 'nonexistent-local-time' | 'ambiguous-local-time' }

/** Résout une heure locale dans le fuseau du site. Refuse l'inexistant ; l'ambiguë exige le décalage. */
export function localVersUtc(tz: string, local: LocalTime): LocalResolution {
  const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute)
  const roundtrip = (t: number) => t + offsetFuseau(tz, t) === localAsUtc
  // Candidats : décalages observés autour de l'instant (couvre les changements d'heure ±1 h).
  const offsets = new Set([
    offsetFuseau(tz, localAsUtc),
    offsetFuseau(tz, localAsUtc - 3 * 3_600_000),
    offsetFuseau(tz, localAsUtc + 3 * 3_600_000),
  ])
  const valides = [...offsets].map(off => localAsUtc - off).filter(t => roundtrip(t))
  const distincts = [...new Set(valides)]
  if (distincts.length === 0) return { ok: false, reason: 'nonexistent-local-time' }
  if (distincts.length > 1) return { ok: false, reason: 'ambiguous-local-time' }
  return { ok: true, utcMs: distincts[0]! }
}

function parseHHMM(texte: string): { hour: number; minute: number } {
  const m = texte.match(/^(\d{2}):(\d{2})$/)
  if (!m) throw new Error(`horaire local attendu « HH:MM », reçu « ${texte} »`)
  return { hour: Number(m[1]), minute: Number(m[2]) }
}

/** Plages ouvertes d'un cycle sur [fromUtcMs, toUtcMs[, exceptions soustraites (union). */
export function fenetresOuvertes(
  tz: string,
  cycle: Cycle,
  exceptions: CalendarException[],
  fromUtcMs: number,
  toUtcMs: number,
): Window[] {
  if (toUtcMs <= fromUtcMs) return []
  const brut: Window[] = []
  const dayMs = 86_400_000
  // Parcourt jour par jour en heure locale du site.
  let jour = Math.floor(fromUtcMs / dayMs)
  const dernierJour = Math.ceil(toUtcMs / dayMs)
  while (jour <= dernierJour) {
    const debutJourUtc = jour * dayMs
    // Jour de la semaine local à ce jour UTC (approximation midi UTC, suffisant pour choisir le quart).
    const dowLocal = new Date(debutJourUtc + 12 * 3_600_000).getUTCDay()
    const dow = dowLocal === 0 ? 7 : dowLocal
    for (const shift of cycle.shifts) {
      if (!shift.daysOfWeek.includes(dow)) continue
      const debut = parseHHMM(shift.startLocal)
      const fin = parseHHMM(shift.endLocal)
      // Résout via la date locale du jour considéré.
      const baseLocal = new Date(debutJourUtc)
      const annee = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric' }).format(baseLocal))
      const mois = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'numeric' }).format(baseLocal))
      const jourLocal = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, day: 'numeric' }).format(baseLocal))
      const resDebut = localVersUtc(tz, { year: annee, month: mois, day: jourLocal, hour: debut.hour, minute: debut.minute })
      const resFin = localVersUtc(tz, { year: annee, month: mois, day: jourLocal, hour: fin.hour, minute: fin.minute })
      if (!resDebut.ok || !resFin.ok) {
        throw new Error(`horaire local ${resDebut.ok ? shift.endLocal : shift.startLocal} inexistant ou ambigu dans ${tz} le ${annee}-${mois}-${jourLocal}`)
      }
      const start = resDebut.utcMs
      let end = resFin.utcMs
      if (end <= start) end += dayMs // quart de nuit traversant minuit
      const a = Math.max(start, fromUtcMs)
      const b = Math.min(end, toUtcMs)
      if (b > a) brut.push({ startUtcMs: a, endUtcMs: b })
    }
    jour += 1
  }
  return soustraireExceptions(fusionner(brut), exceptions, fromUtcMs, toUtcMs)
}

/** Fusionne les plages qui se touchent ou se chevauchent. */
export function fusionner(fenetres: Window[]): Window[] {
  const tries = [...fenetres].sort((a, b) => a.startUtcMs - b.startUtcMs)
  const out: Window[] = []
  for (const f of tries) {
    const dernier = out[out.length - 1]
    if (dernier && f.startUtcMs <= dernier.endUtcMs) {
      dernier.endUtcMs = Math.max(dernier.endUtcMs, f.endUtcMs)
    } else {
      out.push({ ...f })
    }
  }
  return out
}

function couper(f: Window, trou: Window): Window[] {
  const out: Window[] = []
  if (f.startUtcMs < trou.startUtcMs) out.push({ startUtcMs: f.startUtcMs, endUtcMs: Math.min(f.endUtcMs, trou.startUtcMs) })
  if (f.endUtcMs > trou.endUtcMs) out.push({ startUtcMs: Math.max(f.startUtcMs, trou.endUtcMs), endUtcMs: f.endUtcMs })
  return out.filter(w => w.endUtcMs > w.startUtcMs)
}

/** Soustrait l'union des exceptions d'une liste de plages ouvertes. */
export function soustraireExceptions(ouvertes: Window[], exceptions: CalendarException[], fromUtcMs: number, toUtcMs: number): Window[] {
  const trous = fusionner(
    exceptions
      .map(e => ({ startUtcMs: Math.max(e.startUtcMs, fromUtcMs), endUtcMs: Math.min(e.endUtcMs, toUtcMs) }))
      .filter(t => t.endUtcMs > t.startUtcMs),
  )
  let resultat =ouvertes.filter(f => f.endUtcMs > fromUtcMs && f.startUtcMs < toUtcMs)
  for (const trou of trous) {
    resultat = resultat.flatMap(f => couper(f, trou))
  }
  return resultat
}

/** Capacité calendaire : somme des secondes ouvertes (REQ-CAP-001). */
export function capaciteCalendaireSecondes(fenetres: Window[]): number {
  return fenetres.reduce((s, f) => s + (f.endUtcMs - f.startUtcMs) / 1000, 0)
}

/** Reste à faire consommé sur plages ouvertes entre deux instants, pauses exclues (PRO-01). */
export function travailConsommeSurPlages(chargeTotaleSecondes: number, fenetres: Window[], depuisUtcMs: number, maintenantUtcMs: number): number {
  let consomme = 0
  for (const f of fusionner(fenetres)) {
    const a = Math.max(f.startUtcMs, depuisUtcMs)
    const b = Math.min(f.endUtcMs, maintenantUtcMs)
    if (b > a) consomme += (b - a) / 1000
  }
  return Math.min(chargeTotaleSecondes, consomme)
}

/** Découpe une charge interruptible en segments continus sur les plages ouvertes. */
export function segmenter(chargeSecondes: number, fenetres: Window[], earliestUtcMs: number): Window[] {
  let reste = chargeSecondes
  const out: Window[] = []
  for (const f of fusionner(fenetres)) {
    if (f.endUtcMs <= earliestUtcMs) continue
    const a = Math.max(f.startUtcMs, earliestUtcMs)
    const dispo = (f.endUtcMs - a) / 1000
    if (dispo <= 0) continue
    const pris = Math.min(dispo, reste)
    out.push({ startUtcMs: a, endUtcMs: a + pris * 1000 })
    reste -= pris
    if (reste <= 0) break
  }
  return out
}
