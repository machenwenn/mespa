import { validerConfigurationSession } from './lib/config-session'

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') validerConfigurationSession()
}
