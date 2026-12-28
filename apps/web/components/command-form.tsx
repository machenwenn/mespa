'use client'

import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'

interface CsrfState {
  token: string
  error: string | null
}

const CsrfContext = createContext<CsrfState>({ token: '', error: null })

export function CsrfProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<CsrfState>({ token: '', error: null })
  useEffect(() => {
    let active = true
    fetch('/api/v1/auth/csrf', { credentials: 'same-origin', cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('Jeton CSRF indisponible')
        const body = await response.json() as { token: string }
        if (active) setState({ token: body.token, error: null })
      })
      .catch((error: unknown) => {
        if (active) setState({ token: '', error: error instanceof Error ? error.message : 'Jeton CSRF indisponible' })
      })
    return () => { active = false }
  }, [])
  return <CsrfContext.Provider value={state}>{children}</CsrfContext.Provider>
}

export function useCsrf(): CsrfState {
  return useContext(CsrfContext)
}

interface Issue {
  path: string
  message: string
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly issues: Issue[]
  readonly diagnostics: { code?: string; detail?: string; stepCode?: string }[]

  constructor(status: number, body: { code?: string; detail?: string; issues?: Issue[]; diagnostics?: { code?: string; detail?: string; stepCode?: string }[] }) {
    super(body.detail ?? `Erreur HTTP ${status}`)
    this.status = status
    this.code = body.code ?? 'INTERNAL'
    this.issues = body.issues ?? []
    this.diagnostics = body.diagnostics ?? []
  }
}

export async function apiFetch<T>(url: string, body: unknown, token: string, idempotencyKey?: string): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-mespa-csrf': token,
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  })
  const payload = await response.json() as { code?: string; detail?: string; issues?: Issue[]; diagnostics?: { code?: string; detail?: string; stepCode?: string }[] }
  if (!response.ok) throw new ApiError(response.status, payload)
  return payload as T
}

interface CommandFormProps {
  title: string
  description?: string
  permission: string
  permissions: string[]
  build: (data: FormData) => unknown
  children: ReactNode
  submitLabel?: string
  confirmMessage?: string
  resetOnSuccess?: boolean
  onSuccess?: (result: unknown) => void
}

export function CommandForm({
  title,
  description,
  permission,
  permissions,
  build,
  children,
  submitLabel = 'Enregistrer',
  confirmMessage,
  resetOnSuccess = false,
  onSuccess,
}: CommandFormProps) {
  const router = useRouter()
  const { token, error: csrfError } = useCsrf()
  const formRef = useRef<HTMLFormElement>(null)
  const keyRef = useRef(crypto.randomUUID())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  if (!permissions.includes(permission)) return null

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (confirmMessage && !window.confirm(confirmMessage)) return
    const form = event.currentTarget
    setPending(true)
    setError(null)
    setSuccess(null)
    try {
      const result = await apiFetch<unknown>('/api/v1/administration/commands', build(new FormData(form)), token, keyRef.current)
      setSuccess('Enregistrement confirmé.')
      keyRef.current = crypto.randomUUID()
      if (resetOnSuccess) form.reset()
      onSuccess?.(result)
      router.refresh()
    } catch (caught) {
      const apiError = caught instanceof ApiError ? caught : new ApiError(500, { detail: 'Erreur inattendue' })
      setError(apiError)
      const firstPath = apiError.issues[0]?.path.split('.').pop()
      if (firstPath) {
        setTimeout(() => {
          const field = form.querySelector<HTMLElement>(`[name="${CSS.escape(firstPath)}"]`)
          field?.focus()
        }, 0)
      }
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card" aria-labelledby={`titre-${title.replaceAll(/\W/g, '-')}`}>
      <h3 id={`titre-${title.replaceAll(/\W/g, '-')}`}>{title}</h3>
      {description ? <p>{description}</p> : null}
      <form
        ref={formRef}
        onSubmit={submit}
        onInput={() => {
          keyRef.current = crypto.randomUUID()
          setError(null)
          setSuccess(null)
        }}
      >
        {children}
        <label>
          Motif de la commande
          <input name="reason" required maxLength={1000} />
        </label>
        <button type="submit" disabled={pending || !token} aria-busy={pending}>
          {pending ? 'Enregistrement en cours…' : submitLabel}
        </button>
      </form>
      {(error || csrfError) ? (
        <div className="error" role="alert">
          <strong>Commande refusée.</strong>
          <p>{error?.message ?? csrfError}</p>
          {error?.issues.map((issue, index) => <p key={index}>{issue.path} : {issue.message}</p>)}
          {error?.diagnostics.map((diagnostic, index) => (
            <p key={index}>{diagnostic.stepCode ? `${diagnostic.stepCode} — ` : ''}{diagnostic.detail ?? diagnostic.code}</p>
          ))}
        </div>
      ) : null}
      {success ? <p className="success" role="status">{success}</p> : null}
    </section>
  )
}

export function formatDateTime(value: string | Date, timezone: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(typeof value === 'string' ? new Date(value) : value)
}

export function stringValue(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim()
}

export function optionalValue(data: FormData, name: string): string | undefined {
  const value = stringValue(data, name)
  return value || undefined
}

export function numberValue(data: FormData, name: string): number {
  return Number(stringValue(data, name))
}
