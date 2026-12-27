// Ressources et slots : un slot appartient à une seule ressource (REQ-RES-001).
// Aucun chevauchement par slot ; un groupe d'alternatives n'ajoute aucune capacité.

import type { Window } from './calendrier.js'

export interface Slot {
  id: string
  resourceId: string
  label: string
}

export interface Segment extends Window {
  operationId: string
  slotId: string
}

/** Deux segments d'un même slot ne se chevauchent jamais (bornes [début, fin[). */
export function chevauche(a: Window, b: Window): boolean {
  return a.startUtcMs < b.endUtcMs && b.startUtcMs < a.endUtcMs
}

/** Vérifie qu'aucun segment du slot ne chevauche le candidat. */
export function aucunChevauchement(slotId: string, existants: Segment[], candidat: Omit<Segment, 'slotId'> & { slotId?: string }): boolean {
  return !existants.some(s => s.slotId === slotId && chevauche(s, candidat))
}

/** Tous les segments d'une opération, sans entrelacement sur son slot. */
export function segmentsCoherents(segments: Segment[]): boolean {
  const parSlot = new Map<string, Segment[]>()
  for (const s of segments) {
    const liste = parSlot.get(s.slotId) ?? []
    liste.push(s)
    parSlot.set(s.slotId, liste)
  }
  for (const liste of parSlot.values()) {
    const tries = [...liste].sort((a, b) => a.startUtcMs - b.startUtcMs)
    for (let i = 1; i < tries.length; i++) {
      if (tries[i]!.startUtcMs < tries[i - 1]!.endUtcMs) return false
    }
  }
  return segments.every(s => s.endUtcMs > s.startUtcMs)
}

/** Somme des durées des segments = charge restante de l'opération. */
export function dureeTotale(segments: Window[]): number {
  return segments.reduce((s, f) => s + (f.endUtcMs - f.startUtcMs) / 1000, 0)
}
