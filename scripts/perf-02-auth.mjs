import { totpAt } from '../packages/application/dist/index.js'
import { PerfHttpSession } from './perf-02.mjs'

export async function schedulerSession(baseURL, email, password) {
  const session = new PerfHttpSession(baseURL)
  await session.ensureCsrf()
  const login = await session.request('/api/v1/auth/login', {
    method: 'POST',
    body: { schemaVersion: 1, email, password },
  })
  if (login.status !== 200 || login.data?.status !== 'MFA_ENROLLMENT_REQUIRED') {
    throw new Error(`connexion du compte de charge refusée (${login.status})`)
  }
  const secret = login.data.mfaSecret
  const mfa = await session.request('/api/v1/auth/mfa', {
    method: 'POST',
    body: { schemaVersion: 1, code: totpAt(secret, Date.now()) },
  })
  if (mfa.status !== 200 || mfa.data?.status !== 'AUTHENTICATED') {
    throw new Error(`enrôlement MFA du compte de charge refusé (${mfa.status})`)
  }
  return session.cookieHeader()
}
