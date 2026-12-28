export function secretSession(): string {
  const secret = process.env.MESPA_SESSION_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('MESPA_SESSION_SECRET doit être défini avec au moins 32 caractères au démarrage')
  }
  return secret
}

export function dureeVieSessionSecondes(): number {
  const valeur = Number(process.env.MESPA_SESSION_TTL_SECONDS ?? 28_800)
  if (!Number.isInteger(valeur) || valeur < 300 || valeur > 86_400) {
    throw new Error('MESPA_SESSION_TTL_SECONDS doit être un entier entre 300 et 86400')
  }
  return valeur
}

export function validerConfigurationSession(): void {
  secretSession()
  dureeVieSessionSecondes()
}
