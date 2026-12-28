// Primitives communes versionnées du contrat MESPA.
// Identifiants en anglais, explications en français (ADR 0001).

import { z } from 'zod'

/** Version du contrat d'échange. Toute évolution incrémente ce numéro. */
export const SCHEMA_VERSION = 1

export const SchemaVersion = z.literal(SCHEMA_VERSION)

export const Uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'UUID v4 attendu')

/** Horodatage ISO 8601 avec décalage explicite obligatoire (jamais d'heure locale nue). */
export const IsoTimestamp = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
    'ISO 8601 avec décalage UTC obligatoire (ex. 2027-01-11T09:00:00+01:00)',
  )
  .refine(estHorodatageValide, 'date ISO 8601 inexistante ou invalide')

export const Timezone = z
  .string()
  .min(1)
  .max(64)
  .refine(estFuseauValide, 'fuseau IANA inconnu')

function estHorodatageValide(valeur: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(valeur)
  if (!match) return false
  const [, annee, mois, jour, heure, minute, seconde, , , heureDecalage, minuteDecalage] = match
  const an = Number(annee)
  const mo = Number(mois)
  const jo = Number(jour)
  if (mo < 1 || mo > 12 || jo < 1 || jo > new Date(Date.UTC(an, mo, 0)).getUTCDate()) return false
  if (Number(heure) > 23 || Number(minute) > 59 || Number(seconde) > 59) return false
  if (heureDecalage !== undefined && (Number(heureDecalage) > 23 || Number(minuteDecalage) > 59)) return false
  return Number.isFinite(Date.parse(valeur))
}

function estFuseauValide(valeur: string): boolean {
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: valeur }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

/** Durée entière en secondes, strictement positive quand utilisé pour une charge. */
export const DurationSeconds = z.int().nonnegative()

/** Identifiant de corrélation de bout en bout, repris dans les journaux et les événements SSE. */
export const CorrelationId = Uuid

/** En-tête d'idempotence : liée à l'acteur, à la commande et au contenu canonique. */
export const IdempotencyKey = Uuid

/** Erreur métier servie en `application/problem+json` (voir docs/specs/api.md). */
export const ProblemDetails = z.object({
  type: z.string().regex(/^about:blank|[a-z][a-z0-9+.-]*:\/\/[^/]+\/[^#]+$/, 'URI de type de problème'),
  title: z.string().min(1),
  status: z.int().refine(s => [401, 403, 404, 409, 412, 422, 428].includes(s), 'statut prévu par le contrat'),
  detail: z.string().min(1),
  instance: z.string().optional(),
  correlationId: CorrelationId,
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})

export type ProblemDetails = z.infer<typeof ProblemDetails>

/** Corps d'une requête paginée. */
export const PageQuery = z.object({
  from: IsoTimestamp.optional(),
  to: IsoTimestamp.optional(),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.int().min(1).max(1000).default(200),
})

export type PageQuery = z.infer<typeof PageQuery>
