export function horlogeRecette(): (() => Date) | undefined {
  const value = process.env.MESPA_TEST_REFERENCE_DATE
  if (process.env.MESPA_BROWSER_ALLOW_RESET !== '1' || !value) return undefined
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) throw new Error('MESPA_TEST_REFERENCE_DATE invalide')
  return () => new Date(date)
}

export function dateRecette(): Date | undefined {
  return horlogeRecette()?.()
}

export function optionsHorlogeRecette(): { now?: () => Date } {
  const now = horlogeRecette()
  return now ? { now } : {}
}
