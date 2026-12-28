'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { ApiError, apiFetch, stringValue, useCsrf } from './command-form'

interface AuthResponse {
  status: string
  mfaSecret?: string
  otpauthUrl?: string
  issues?: { path: string; message: string }[]
  detail?: string
  code?: string
}

function AuthForm({ mode }: { mode: 'bootstrap' | 'login' }) {
  const router = useRouter()
  const { token, error: csrfError } = useCsrf()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [mfa, setMfa] = useState<{ secret: string; url: string } | null>(null)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    setPending(true)
    setError(null)
    try {
      if (mfa) {
        await apiFetch<AuthResponse>('/api/v1/auth/mfa', {
          schemaVersion: 1,
          code: stringValue(data, 'code'),
        }, token)
      } else {
        const path = mode === 'bootstrap' ? '/api/v1/auth/bootstrap' : '/api/v1/auth/login'
        const body = mode === 'bootstrap'
          ? {
              schemaVersion: 1,
              email: stringValue(data, 'email'),
              displayName: stringValue(data, 'displayName'),
              password: stringValue(data, 'password'),
              siteCode: stringValue(data, 'siteCode'),
              timezone: stringValue(data, 'timezone'),
            }
          : {
              schemaVersion: 1,
              email: stringValue(data, 'email'),
              password: stringValue(data, 'password'),
              totpCode: stringValue(data, 'totpCode') || undefined,
            }
        const result = await apiFetch<AuthResponse>(path, body, token)
        if (result.status === 'MFA_ENROLLMENT_REQUIRED') {
          setMfa({ secret: result.mfaSecret!, url: result.otpauthUrl! })
          return
        }
      }
      router.replace('/administration')
      router.refresh()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : new ApiError(500, { detail: 'Erreur inattendue' }))
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="narrow">
      <h1>{mode === 'bootstrap' ? 'Amorçage local de MESPA' : 'Connexion locale'}</h1>
      <p>
        {mode === 'bootstrap'
          ? 'Créez le premier administrateur et le site initial. Cette opération est unique et auditée.'
          : 'Utilisez votre compte local. Un administrateur doit terminer l’enrôlement MFA.'}
      </p>
      {mfa ? (
        <section className="card" aria-labelledby="mfa-title">
          <h2 id="mfa-title">Enrôlement MFA</h2>
          <p>Ajoutez ce compte dans votre application TOTP, puis saisissez le code à six chiffres.</p>
          <p><a href={mfa.url}>Ouvrir l’enrôlement dans l’application TOTP</a></p>
          <label>
            Clé manuelle
            <input value={mfa.secret} readOnly onFocus={event => event.currentTarget.select()} />
          </label>
        </section>
      ) : null}
      <form onSubmit={submit} className="card">
        {mfa ? (
          <label>
            Code MFA à six chiffres
            <input name="code" required inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" autoFocus />
          </label>
        ) : (
          <>
            <label>
              Adresse électronique
              <input name="email" type="email" required autoComplete="username" />
            </label>
            {mode === 'bootstrap' ? (
              <>
                <label>
                  Nom affiché
                  <input name="displayName" required autoComplete="name" />
                </label>
                <label>
                  Code du site initial
                  <input name="siteCode" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" />
                </label>
                <label>
                  Fuseau du site
                  <input name="timezone" required placeholder="Europe/Paris" />
                </label>
              </>
            ) : null}
            <label>
              Mot de passe
              <input
                name="password"
                type="password"
                required
                minLength={12}
                maxLength={128}
                autoComplete={mode === 'bootstrap' ? 'new-password' : 'current-password'}
              />
            </label>
            {mode === 'login' ? (
              <label>
                Code MFA si déjà enrôlé
                <input name="totpCode" inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" />
              </label>
            ) : null}
          </>
        )}
        <button type="submit" disabled={pending || !token} aria-busy={pending}>
          {pending ? 'Vérification en cours…' : mfa ? 'Valider le MFA' : mode === 'bootstrap' ? 'Créer l’administrateur' : 'Se connecter'}
        </button>
      </form>
      {(error || csrfError) ? (
        <div className="error" role="alert">
          <strong>Accès refusé.</strong>
          <p>{error?.message ?? csrfError}</p>
          {error?.issues.map((issue, index) => <p key={index}>{issue.path} : {issue.message}</p>)}
        </div>
      ) : null}
    </main>
  )
}

export function AuthPage({ mode }: { mode: 'bootstrap' | 'login' }) {
  return <AuthForm mode={mode} />
}

export function LogoutButton() {
  const router = useRouter()
  const { token } = useCsrf()
  const [pending, setPending] = useState(false)
  const logout = async () => {
    setPending(true)
    try {
      await apiFetch('/api/v1/auth/logout', { schemaVersion: 1 }, token)
      router.replace('/connexion')
      router.refresh()
    } finally {
      setPending(false)
    }
  }
  return <button type="button" onClick={logout} disabled={pending || !token}>{pending ? 'Déconnexion…' : 'Se déconnecter'}</button>
}
