'use client'

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import Link from 'next/link'

import type { lireConsoleAdministration, lireDetailOFAdmin, listerOFAdmin } from '@mespa/persistence'

import { scopeTimezone, sectionTimezone, siteTimezone } from '@/lib/timezones'

import {
  ApiError,
  apiFetch,
  CommandForm,
  formatDateTime,
  numberValue,
  optionalValue,
  stringValue,
  useCsrf,
} from './command-form'
import { emptyRoutingStep, RoutingEditor, routingStepsToApi, type RoutingStepForm } from './routing-editor'

type ConsoleData = Awaited<ReturnType<typeof lireConsoleAdministration>>
type OrderPage = Awaited<ReturnType<typeof listerOFAdmin>>
type OrderDetail = Awaited<ReturnType<typeof lireDetailOFAdmin>>

interface Option {
  value: string
  label: string
}

interface Props {
  data: ConsoleData
  orders: OrderPage
  detail: OrderDetail | null
  scopeKind: 'global' | 'site' | 'section'
  activeSectionId?: string
  siteId?: string
  search?: string
  cursor?: string
  includeHistory: boolean
  workOrderId?: string
}

interface ReleasePreview {
  workOrderId: string
  version: number
  gammeRevision: string
  gammeVersion: number
  totalSeconds: number
  operations: { code: string; position: number; totalSeconds: number; setupSeconds: number; startupSeconds: number; runSeconds: number; ruleVersion: string }[]
}

interface CalendarPreview {
  date: string
  timezone: string
  slots: { slotId: string; intervals: { startAt: string; endAt: string; status: 'OUVERT' | 'FERME' | 'ZERO' | 'INCONNU'; headcount: number | null }[] }[]
}

function SelectField({ label, name, options, multiple = false, defaultValue, required = true }: {
  label: string
  name: string
  options: Option[]
  multiple?: boolean
  defaultValue?: string
  required?: boolean
}) {
  return (
    <label>
      {label}
      <select name={name} multiple={multiple} defaultValue={defaultValue} required={required} disabled={options.length === 0}>
        {options.length === 0 ? <option value="">Aucun élément disponible</option> : null}
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      {options.length === 0 ? <small>Créez d’abord le référentiel requis.</small> : null}
    </label>
  )
}

function lines(value: string): string[] {
  return value.split('\n').map(line => line.trim()).filter(Boolean)
}

function parseLines(value: string, expected: number, label: string): string[] {
  const parts = value.split('|').map(part => part.trim())
  if (parts.length !== expected || parts.some(part => !part)) {
    throw new ApiError(422, { detail: `${label} : format attentendu à ${expected} parties séparées par |` })
  }
  return parts
}

function parseVersioned(value: string): { id: string; version: number } {
  const [id, version] = value.split(':')
  if (!id || !version) throw new ApiError(422, { detail: 'Sélection versionnée invalide' })
  return { id, version: Number(version) }
}

function parseScope(value: string): { kind: 'site' | 'section' | 'resource'; refId: string } {
  const [kind, refId] = value.split(':')
  if (!['site', 'section', 'resource'].includes(kind ?? '') || !refId) {
    throw new ApiError(422, { detail: 'Portée invalide' })
  }
  return { kind: kind as 'site' | 'section' | 'resource', refId }
}

function Table({ caption, headers, children }: { caption: string; headers: string[]; children: ReactNode }) {
  return (
    <div className="table-scroll">
      <table>
        <caption>{caption}</caption>
        <thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function AdministrationConsoleInner(props: Props) {
  const { data, orders, detail, activeSectionId, siteId, search, cursor, includeHistory } = props
  const isGlobal = props.scopeKind === 'global'
  const canAdminSite = props.scopeKind !== 'section'
  const [steps, setSteps] = useState<RoutingStepForm[]>(() => [emptyRoutingStep(data.pools)])
  const [releasePreview, setReleasePreview] = useState<ReleasePreview | null>(null)
  const [releaseError, setReleaseError] = useState<ApiError | null>(null)
  const [releasePending, setReleasePending] = useState(false)
  const [calendarPreview, setCalendarPreview] = useState<CalendarPreview | null>(null)
  const [calendarError, setCalendarError] = useState<ApiError | null>(null)
  const [calendarPending, setCalendarPending] = useState(false)
  const { token } = useCsrf()
  const timezoneForSite = (siteId: string) => siteTimezone(data.sites, siteId)
  const timezoneForSection = (sectionId?: string) => sectionTimezone(data.sites, data.sections, sectionId)
  const timezoneForScope = (scope: string) => scopeTimezone(data.sites, data.sections, data.resources, scope)
  const activeTimezone = timezoneForSection(activeSectionId)

  useEffect(() => {
    setSteps(current => current.map(step => ({
      ...step,
      workforce: Object.fromEntries(data.pools.map(pool => [pool.id, step.workforce[pool.id] ?? { setup: '', startup: '', run: '' }])),
    })))
  }, [data.pools])

  const siteOptions = data.sites.map(site => ({ value: site.id, label: `${site.code} — ${site.timezone}` }))
  const sectionOptions = data.sections.map(section => ({ value: section.id, label: `${section.code} — ${section.name}` }))
  const resourceOptions = data.resources.map(resource => ({ value: `${resource.id}:${resource.lockVersion}`, label: `${resource.code} (v${resource.lockVersion})` }))
  const userOptions = data.users.map(user => ({ value: `${user.userId}:${user.lockVersion}`, label: `${user.email} (v${user.lockVersion})` }))
  const scopeOptions = [
    ...data.sites.map(site => ({ value: `site:${site.id}`, label: `Site — ${site.code}` })),
    ...data.sections.map(section => ({ value: `section:${section.id}`, label: `Section — ${section.code}` })),
    ...data.resources.map(resource => ({ value: `resource:${resource.id}`, label: `Ressource — ${resource.code}` })),
  ]
  const slotOptions = data.resources.flatMap(resource => resource.slots.map(slot => ({ value: slot.id, label: `${resource.code} — ${slot.label}` })))
  const poolOptions = data.pools.map(pool => ({ value: pool.id, label: pool.code }))
  const calendarOptions = data.calendars.map(calendar => ({ value: calendar.id, label: calendar.label }))
  const cycleOptions = data.calendars.flatMap(calendar => calendar.cycles.map(cycle => ({ value: cycle.id, label: `${calendar.label} — ${cycle.label}` })))
  const draftOptions = data.revisions.filter(revision => revision.routingId && revision.status === 'DRAFT').map(revision => ({
    value: `${revision.routingId}:${revision.lockVersion}`,
    label: `${revision.articleCode} ${revision.revisionCode} — ${revision.routingCode} (v${revision.lockVersion})`,
  }))
  const publishedRevisionOptions = data.revisions.filter(revision => revision.articleRevisionId && revision.status === 'PUBLISHED').map(revision => ({
    value: revision.articleRevisionId,
    label: `${revision.articleCode} ${revision.revisionCode} v${revision.revisionVersion} — ${revision.unit}`,
  }))
  const draftOrderOptions = orders.items.filter(order => order.state === 'DRAFT').map(order => ({
    value: `${order.workOrderId}:${order.lockVersion}`,
    label: `${order.references.map(reference => reference.number).join(', ') || order.workOrderId} (v${order.lockVersion})`,
  }))

  const previewRelease = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dataForm = new FormData(event.currentTarget)
    setReleasePending(true)
    setReleaseError(null)
    setReleasePreview(null)
    try {
      const selected = parseVersioned(stringValue(dataForm, 'order'))
      const response = await apiFetch<{ result: ReleasePreview }>('/api/v1/administration/release-preview', {
        schemaVersion: 1,
        workOrderId: selected.id,
      }, token)
      setReleasePreview(response.result)
    } catch (caught) {
      setReleaseError(caught instanceof ApiError ? caught : new ApiError(500, { detail: 'Erreur inattendue' }))
    } finally {
      setReleasePending(false)
    }
  }

  const previewCalendar = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dataForm = new FormData(event.currentTarget)
    setCalendarPending(true)
    setCalendarError(null)
    setCalendarPreview(null)
    try {
      const response = await apiFetch<{ result: CalendarPreview }>('/api/v1/administration/calendar-preview', {
        schemaVersion: 1,
        sectionId: stringValue(dataForm, 'sectionId'),
        resourceId: parseVersioned(stringValue(dataForm, 'resource')).id,
        poolId: stringValue(dataForm, 'poolId'),
        date: stringValue(dataForm, 'date'),
      }, token)
      setCalendarPreview(response.result)
    } catch (caught) {
      setCalendarError(caught instanceof ApiError ? caught : new ApiError(500, { detail: 'Erreur inattendue' }))
    } finally {
      setCalendarPending(false)
    }
  }

  const pageHref = (next?: string | null) => {
    const parameters = new URLSearchParams()
    parameters.set('scope', props.scopeKind)
    if (activeSectionId) parameters.set('section', activeSectionId)
    if (siteId) parameters.set('site', siteId)
    if (search) parameters.set('search', search)
    if (includeHistory) parameters.set('history', 'true')
    if (next) parameters.set('cursor', next)
    return `/administration?${parameters.toString()}`
  }

  return (
    <main className="wide">
      <h1>Administration de l’atelier</h1>
      <p>Les commandes sont validées et auditées côté serveur. Les dates sont affichées en heure locale, les échanges restent en UTC.</p>
      <p className="permissions"><strong>Droits effectifs :</strong> {data.permissions.join(', ') || 'aucun'}</p>
      <nav className="tabs" aria-label="Sections d’administration">
        <a href="#organisation">Organisation</a>
        <a href="#horaires">Horaires et équipes</a>
        <a href="#gammes">Articles et gammes</a>
        <a href="#of">OF et avancement</a>
        <a href="#utilisateurs">Utilisateurs</a>
        <a href="#profils">Profils et effets</a>
      </nav>

      <section id="organisation">
        <h2>Organisation et ressources</h2>
        <div className="grid cards">
          {isGlobal ? (
            <CommandForm title="Créer un site" permission="admin.organization.write" permissions={data.permissions} resetOnSuccess build={form => ({
              schemaVersion: 1, kind: 'site.create', reason: stringValue(form, 'reason'), code: stringValue(form, 'code'), timezone: stringValue(form, 'timezone'),
            })}>
              <label>Code du site<input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
              <label>Fuseau IANA<input name="timezone" required placeholder="Europe/Paris" /></label>
            </CommandForm>
          ) : null}
          {canAdminSite ? (
            <CommandForm title="Créer une section" permission="admin.organization.write" permissions={data.permissions} resetOnSuccess build={form => ({
              schemaVersion: 1, kind: 'section.create', reason: stringValue(form, 'reason'), siteId: stringValue(form, 'siteId'), code: stringValue(form, 'code'), name: stringValue(form, 'name'),
            })}>
              <SelectField label="Site" name="siteId" options={siteOptions} defaultValue={siteId} />
              <label>Code<input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
              <label>Nom<input name="name" required maxLength={200} /></label>
            </CommandForm>
          ) : null}
          <CommandForm title="Créer une machine et ses slots" permission="admin.organization.write" permissions={data.permissions} resetOnSuccess build={form => ({
            schemaVersion: 1,
            kind: 'resource.create',
            reason: stringValue(form, 'reason'),
            sectionId: stringValue(form, 'sectionId'),
            code: stringValue(form, 'code'),
            resourceKind: stringValue(form, 'resourceKind'),
            slots: lines(stringValue(form, 'slots')).map(line => {
              const [label, initialSetupKey] = line.split('|').map(value => value.trim())
              return { label, initialSetupKey: initialSetupKey || undefined }
            }),
          })}>
            <SelectField label="Section" name="sectionId" options={sectionOptions} defaultValue={activeSectionId} />
            <label>Code<input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
            <label>Type<select name="resourceKind"><option value="machine">Machine</option><option value="poste">Poste</option></select></label>
            <label>Slots : LIBELLE|CLÉ_DE_RÉGLAGE_INITIALE (clé facultative), un par ligne<textarea name="slots" required rows={3} /></label>
          </CommandForm>
          <CommandForm title="Modifier ou désactiver une ressource" permission="admin.organization.write" permissions={data.permissions} build={form => {
            const resource = parseVersioned(stringValue(form, 'resource'))
            return {
              schemaVersion: 1,
              kind: 'resource.update',
              reason: stringValue(form, 'reason'),
              resourceId: resource.id,
              expectedVersion: resource.version,
              code: stringValue(form, 'code'),
              disabledAt: form.get('reactivate') === 'on' ? null : optionalValue(form, 'disabledAt'),
              validFrom: form.get('clearValidFrom') === 'on' ? null : optionalValue(form, 'validFrom'),
              validTo: form.get('clearValidTo') === 'on' ? null : optionalValue(form, 'validTo'),
            }
          }}>
            <SelectField label="Ressource et version lue" name="resource" options={resourceOptions} />
            <label>Nouveau code<input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
            <label>Désactivation datée ISO 8601<input name="disabledAt" placeholder="2027-01-11T22:00:00+01:00" /></label>
            <label className="inline"><input type="checkbox" name="reactivate" />Réactiver (efface la désactivation)</label>
            <label>Début de validité ISO 8601<input name="validFrom" /></label>
            <label className="inline"><input type="checkbox" name="clearValidFrom" />Effacer explicitement le début de validité</label>
            <label>Fin de validité ISO 8601<input name="validTo" /></label>
            <label className="inline"><input type="checkbox" name="clearValidTo" />Effacer explicitement la fin de validité</label>
          </CommandForm>
          <CommandForm title="Créer un groupe d’alternatives" permission="admin.organization.write" permissions={data.permissions} resetOnSuccess build={form => ({
            schemaVersion: 1,
            kind: 'resource-group.create',
            reason: stringValue(form, 'reason'),
            sectionId: stringValue(form, 'sectionId'),
            code: stringValue(form, 'code'),
            slotIds: form.getAll('slotIds').map(String),
          })}>
            <SelectField label="Section" name="sectionId" options={sectionOptions} defaultValue={activeSectionId} />
            <label>Code du groupe<input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
            <SelectField label="Slots membres" name="slotIds" options={slotOptions} multiple />
          </CommandForm>
        </div>
        <Table caption="Ressources et slots persistés — dates dans le fuseau de chaque site" headers={['Code', 'Section', 'Type', 'Version', 'Slots', 'État']}>
          {data.resources.map(resource => (
            <tr key={resource.id}>
              <td>{resource.code}</td>
              <td>{data.sections.find(section => section.id === resource.sectionId)?.code ?? resource.sectionId}</td>
              <td>{resource.kind}</td>
              <td>{resource.lockVersion}</td>
              <td>{resource.slots.map(slot => slot.label).join(', ') || 'Aucun'}</td>
              <td>{resource.disabledAt ? `Désactivée le ${formatDateTime(resource.disabledAt, timezoneForSection(resource.sectionId))}` : 'Active'}</td>
            </tr>
          ))}
        </Table>
        {data.resources.length === 0 ? <p className="empty">Aucune ressource dans ce périmètre. Créez une section puis une machine à un ou plusieurs slots.</p> : null}
      </section>

      <section id="horaires">
        <h2>Horaires et équipes</h2>
        <div className="grid cards">
          {canAdminSite ? (
            <CommandForm title="Créer un calendrier" permission="admin.calendar.write" permissions={data.permissions} resetOnSuccess build={form => {
              const cycles = new Map<string, { label: string; shifts: { daysOfWeek: number[]; startLocal: string; endLocal: string }[] }>()
              for (const line of lines(stringValue(form, 'cycles'))) {
                const [label, days, startLocal, endLocal] = parseLines(line, 4, 'Cycle')
                const shift = { daysOfWeek: days!.split(',').map(Number), startLocal: startLocal!, endLocal: endLocal! }
                cycles.set(label!, { label: label!, shifts: [...(cycles.get(label!)?.shifts ?? []), shift] })
              }
              return {
                schemaVersion: 1,
                kind: 'calendar.create',
                reason: stringValue(form, 'reason'),
                siteId: stringValue(form, 'siteId'),
                label: stringValue(form, 'label'),
                cycles: [...cycles.values()],
                exceptions: [],
              }
            }}>
              <SelectField label="Site" name="siteId" options={siteOptions} defaultValue={siteId} />
              <label>Libellé<input name="label" required /></label>
              <label>Cycles : LIBELLE|JOURS,EX:1,2,3|DEBUT|FIN, une plage par ligne<textarea name="cycles" required rows={4} placeholder="Nuit|1,2,3,4,5,6,7|22:00|06:00" /></label>
            </CommandForm>
          ) : null}
          {canAdminSite ? (
            <CommandForm title="Affecter un calendrier" permission="admin.calendar.write" permissions={data.permissions} resetOnSuccess build={form => ({
              schemaVersion: 1,
              kind: 'calendar.assign',
              reason: stringValue(form, 'reason'),
              calendarId: stringValue(form, 'calendarId'),
              cycleId: stringValue(form, 'cycleId'),
              resourceId: stringValue(form, 'targetType') === 'resource' ? parseVersioned(stringValue(form, 'target')).id : undefined,
              poolId: stringValue(form, 'targetType') === 'pool' ? stringValue(form, 'target') : undefined,
              fromAt: stringValue(form, 'fromAt'),
              toAt: stringValue(form, 'toAt'),
            })}>
              <SelectField label="Calendrier" name="calendarId" options={calendarOptions} />
              <SelectField label="Cycle" name="cycleId" options={cycleOptions} />
              <label>Cible<select name="targetType"><option value="resource">Ressource</option><option value="pool">Groupe d’effectif</option></select></label>
              <SelectField label="Ressource versionnée ou groupe" name="target" options={[...resourceOptions, ...poolOptions]} />
              <label>Début ISO 8601<input name="fromAt" required placeholder="2027-01-11T00:00:00+01:00" /></label>
              <label>Fin ISO 8601<input name="toAt" required placeholder="2027-02-01T00:00:00+01:00" /></label>
            </CommandForm>
          ) : null}
          {canAdminSite ? (
            <CommandForm title="Ajouter une exception" permission="admin.calendar.write" permissions={data.permissions} resetOnSuccess build={form => ({
              schemaVersion: 1,
              kind: 'calendar.exception',
              reason: stringValue(form, 'reason'),
              calendarId: stringValue(form, 'calendarId'),
              exception: {
                kind: stringValue(form, 'kind'),
                startAt: stringValue(form, 'startAt'),
                endAt: stringValue(form, 'endAt'),
                label: stringValue(form, 'label'),
              },
            })}>
              <SelectField label="Calendrier" name="calendarId" options={calendarOptions} />
              <label>Type<select name="kind"><option value="closure">Fermeture</option><option value="maintenance">Maintenance</option></select></label>
              <label>Début ISO 8601<input name="startAt" required /></label>
              <label>Fin ISO 8601<input name="endAt" required /></label>
              <label>Libellé<input name="label" required /></label>
            </CommandForm>
          ) : null}
          <CommandForm title="Créer un groupe d’effectif" permission="admin.workforce.write" permissions={data.permissions} resetOnSuccess build={form => ({
            schemaVersion: 1,
            kind: 'workforce.create',
            reason: stringValue(form, 'reason'),
            sectionId: stringValue(form, 'sectionId'),
            code: stringValue(form, 'code'),
            windows: lines(stringValue(form, 'windows')).map(line => {
              const [startAt, endAt, headcount] = parseLines(line, 3, 'Plage d’effectif')
              return { startAt, endAt, headcount: Number(headcount) }
            }),
          })}>
            <SelectField label="Section" name="sectionId" options={sectionOptions} defaultValue={activeSectionId} />
            <label>Code du groupe<input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
            <label>Plages : DEBUT_ISO|FIN_ISO|EFFECTIF, une par ligne<textarea name="windows" required rows={4} placeholder="2027-01-11T21:00:00Z|2027-01-12T05:00:00Z|2" /></label>
          </CommandForm>
          <CommandForm title="Partager un groupe d’effectif" permission="admin.workforce.write" permissions={data.permissions} resetOnSuccess build={form => ({
            schemaVersion: 1,
            kind: 'workforce.share',
            reason: stringValue(form, 'reason'),
            poolId: stringValue(form, 'poolId'),
            sectionId: stringValue(form, 'sectionId'),
          })}>
            <SelectField label="Groupe d’effectif" name="poolId" options={poolOptions} />
            <SelectField label="Section invitée" name="sectionId" options={sectionOptions} />
          </CommandForm>
        </div>
        <form onSubmit={previewCalendar} className="card">
          <h3>Aperçu journalier</h3>
          <SelectField label="Section" name="sectionId" options={sectionOptions} defaultValue={activeSectionId} />
          <SelectField label="Ressource" name="resource" options={resourceOptions} />
          <SelectField label="Groupe d’effectif" name="poolId" options={poolOptions} />
          <label>Date locale<input type="date" name="date" required /></label>
          <button type="submit" disabled={calendarPending || !token}>{calendarPending ? 'Calcul en cours…' : 'Afficher l’apercu'}</button>
        </form>
        {calendarError ? <div className="error" role="alert">{calendarError.message}</div> : null}
        {calendarPreview ? (
          <Table caption={`Aperçu du ${calendarPreview.date} — ${calendarPreview.timezone}`} headers={['Slot', 'Début', 'Fin', 'État', 'Effectif']}>
            {calendarPreview.slots.flatMap(slot => slot.intervals.map((interval, index) => (
              <tr key={`${slot.slotId}-${index}`}>
                <td>{slot.slotId.slice(0, 8)}</td>
                <td>{formatDateTime(interval.startAt, calendarPreview.timezone)}</td>
                <td>{formatDateTime(interval.endAt, calendarPreview.timezone)}</td>
                <td><strong>{interval.status}</strong></td>
                <td>{interval.headcount ?? 'Non connu'}</td>
              </tr>
            )))}
          </Table>
        ) : null}
        <Table caption="Calendriers et affectations — dates dans le fuseau de chaque site" headers={['Calendrier', 'Cycles', 'Exceptions', 'Affectations']}>
          {data.calendars.map(calendar => (
            <tr key={calendar.id}>
              <td>{calendar.label}</td>
              <td>{calendar.cycles.map(cycle => `${cycle.label} ${cycle.startLocal}–${cycle.endLocal}`).join(', ') || 'Aucun'}</td>
              <td>{calendar.exceptions.length}</td>
              <td>{calendar.assignments.map(assignment => `${assignment.resourceId ?? assignment.poolId} : ${formatDateTime(assignment.fromAt, timezoneForSite(calendar.siteId))} → ${formatDateTime(assignment.toAt, timezoneForSite(calendar.siteId))}`).join(', ') || 'Aucune'}</td>
            </tr>
          ))}
        </Table>
      </section>

      <section id="gammes">
        <h2>Article et gamme</h2>
        {canAdminSite ? (
          <CommandForm title="Enregistrer un brouillon de gamme" permission="admin.routing.write" permissions={data.permissions} build={form => ({
            schemaVersion: 1,
            kind: 'routing.draft',
            reason: stringValue(form, 'reason'),
            siteId: stringValue(form, 'siteId'),
            articleCode: stringValue(form, 'articleCode'),
            unit: stringValue(form, 'unit'),
            revisionCode: stringValue(form, 'revisionCode'),
            revisionVersion: numberValue(form, 'revisionVersion'),
            routingCode: stringValue(form, 'routingCode'),
            routingVersion: numberValue(form, 'routingVersion'),
            validFrom: optionalValue(form, 'validFrom'),
            validTo: optionalValue(form, 'validTo'),
            steps: routingStepsToApi(steps, stringValue(form, 'unit')),
          })}>
            <SelectField label="Site" name="siteId" options={siteOptions} defaultValue={siteId} />
            <div className="grid">
              <label>Code article<input name="articleCode" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
              <label>Unité<input name="unit" required /></label>
              <label>Code révision<input name="revisionCode" required /></label>
              <label>Version révision<input name="revisionVersion" type="number" min="1" step="1" required /></label>
              <label>Code gamme<input name="routingCode" required /></label>
              <label>Version gamme<input name="routingVersion" type="number" min="1" step="1" required /></label>
              <label>Début de validité ISO<input name="validFrom" /></label>
              <label>Fin de validité ISO<input name="validTo" /></label>
            </div>
            <RoutingEditor steps={steps} slots={slotOptions.map(slot => ({ id: slot.value, label: slot.label }))} groups={data.groups} pools={data.pools} onChange={setSteps} />
          </CommandForm>
        ) : null}
        {canAdminSite ? (
          <CommandForm title="Publier un brouillon immuable" permission="admin.routing.write" permissions={data.permissions} confirmMessage="Confirmer la publication immuable de cette gamme ?" build={form => {
            const routing = parseVersioned(stringValue(form, 'routing'))
            return {
              schemaVersion: 1,
              kind: 'routing.publish',
              reason: stringValue(form, 'reason'),
              routingId: routing.id,
              expectedVersion: routing.version,
            }
          }}>
            <SelectField label="Brouillon et version relue" name="routing" options={draftOptions} />
          </CommandForm>
        ) : null}
        <Table caption="Révisions et statuts" headers={['Article', 'Révision', 'Gamme', 'Statut', 'Version technique']}>
          {data.revisions.map(revision => (
            <tr key={`${revision.articleRevisionId}-${revision.routingId ?? 'sans'}`}>
              <td>{revision.articleCode} ({revision.unit})</td>
              <td>{revision.revisionCode} v{revision.revisionVersion}</td>
              <td>{revision.routingCode ? `${revision.routingCode} v${revision.routingVersion}` : 'Sans gamme'}</td>
              <td>{revision.status ?? 'Brouillon article'}</td>
              <td>{revision.lockVersion ?? '—'}</td>
            </tr>
          ))}
        </Table>
      </section>

      <section id="of">
        <h2>OF et avancement</h2>
        <form method="get" action="/administration" className="card">
          <h3>Charger une section et rechercher un OF</h3>
          <input type="hidden" name="scope" value={props.scopeKind} />
          {siteId ? <input type="hidden" name="site" value={siteId} /> : null}
          <SelectField label="Section" name="section" options={sectionOptions} defaultValue={activeSectionId} />
          <label>Numéro externe<input type="search" name="search" defaultValue={search} /></label>
          <label className="inline"><input type="checkbox" name="history" value="true" defaultChecked={includeHistory} />Inclure l’historique</label>
          <button type="submit">Charger</button>
        </form>
        <div className="grid cards">
          <CommandForm title="Créer un OF" permission="work-order.create" permissions={data.permissions} resetOnSuccess build={form => ({
            schemaVersion: 1,
            kind: 'work-order.create',
            reason: stringValue(form, 'reason'),
            sectionId: stringValue(form, 'sectionId'),
            articleRevisionId: stringValue(form, 'articleRevisionId'),
            quantity: numberValue(form, 'quantity'),
            unit: stringValue(form, 'unit'),
            dueAt: optionalValue(form, 'dueAt'),
            externalRef: optionalValue(form, 'number') ? {
              source: stringValue(form, 'source'),
              number: stringValue(form, 'number'),
              sequence: optionalValue(form, 'sequence'),
            } : undefined,
            urgency: optionalValue(form, 'urgencyMotive') ? {
              motive: stringValue(form, 'urgencyMotive'),
              weight: numberValue(form, 'urgencyWeight'),
              validUntil: optionalValue(form, 'urgencyValidUntil'),
            } : undefined,
          })}>
            <SelectField label="Section" name="sectionId" options={sectionOptions} defaultValue={activeSectionId} />
            <SelectField label="Révision publiée" name="articleRevisionId" options={publishedRevisionOptions} />
            <label>Quantité<input name="quantity" type="number" min="0" step="any" required /></label>
            <label>Unité<input name="unit" required /></label>
            <label>Échéance ISO<input name="dueAt" /></label>
            <label>Source externe<input name="source" /></label>
            <label>Numéro externe<input name="number" /></label>
            <label>Séquence<input name="sequence" /></label>
            <label>Motif d’urgence<input name="urgencyMotive" /></label>
            <label>Poids d’urgence<input name="urgencyWeight" type="number" min="1" max="100" step="1" /></label>
            <label>Validité de l’urgence ISO<input name="urgencyValidUntil" /></label>
          </CommandForm>
          <form onSubmit={previewRelease} className="card">
            <h3>Prévisualiser la libération</h3>
            <SelectField label="OF brouillon et version" name="order" options={draftOrderOptions} />
            <button type="submit" disabled={releasePending || !token}>{releasePending ? 'Calcul en cours…' : 'Calculer la charge serveur'}</button>
          </form>
        </div>
        {releaseError ? <div className="error" role="alert">{releaseError.message}</div> : null}
        {releasePreview ? (
          <section className="card">
            <h3>Confirmation de libération — {releasePreview.gammeRevision} v{releasePreview.gammeVersion}</h3>
            <Table caption={`Charge totale : ${releasePreview.totalSeconds} s`} headers={['Opération', 'Position', 'Réglage', 'Démarrage', 'Marche', 'Total', 'Règle']}>
              {releasePreview.operations.map(operation => (
                <tr key={operation.code}>
                  <td>{operation.code}</td><td>{operation.position}</td><td>{operation.setupSeconds}</td><td>{operation.startupSeconds}</td><td>{operation.runSeconds}</td><td>{operation.totalSeconds}</td><td>{operation.ruleVersion}</td>
                </tr>
              ))}
            </Table>
            <CommandForm title="Confirmer la libération" permission="work-order.release" permissions={data.permissions} confirmMessage="Confirmer le figement de cette révision et de ces charges ?" build={form => ({
              schemaVersion: 1,
              kind: 'work-order.release',
              reason: stringValue(form, 'reason'),
              workOrderId: releasePreview.workOrderId,
              expectedVersion: releasePreview.version,
              confirmation: form.get('confirmation') === 'on',
            })}>
              <input type="hidden" name="workOrderId" value={releasePreview.workOrderId} />
              <label className="inline"><input type="checkbox" name="confirmation" required />Je confirme la révision et la charge affichées</label>
            </CommandForm>
          </section>
        ) : null}
        <Table caption={`OF — ${orders.total} résultat(s) — ${activeTimezone}`} headers={['Références', 'État', 'Quantité', 'Échéance', 'Gamme figée', 'Opérations', 'Charge / reste', 'Détail']}>
          {orders.items.map(order => (
            <tr key={order.workOrderId}>
              <td>{order.references.map(reference => reference.number).join(', ') || order.workOrderId.slice(0, 8)}</td>
              <td>{order.state}</td>
              <td>{order.quantity} {order.unit}</td>
              <td>{order.dueAt ? formatDateTime(order.dueAt, timezoneForSection(order.sectionId)) : 'Non fixée'}</td>
              <td>{order.gammeRevision ? `${order.gammeRevision} v${order.gammeVersion}` : 'Non libéré'}</td>
              <td>{order.operationCount}</td>
              <td>{order.totalSeconds} s / {order.remainingSeconds} s</td>
              <td><Link href={`${pageHref()}&workOrder=${order.workOrderId}`}>Ouvrir</Link></td>
            </tr>
          ))}
        </Table>
        <nav className="pagination" aria-label="Pagination des OF">
          {cursor ? <Link href={pageHref()}>Première page</Link> : null}
          {orders.nextCursor ? <Link href={pageHref(orders.nextCursor)}>Page suivante</Link> : null}
        </nav>
        {detail ? (
          <section className="card">
            <h3>Détail de l’OF {detail.references.map(reference => reference.number).join(', ')}</h3>
            <p>État {detail.state} · version {detail.lockVersion} · {detail.quantity} {detail.unit} · fuseau {timezoneForSection(detail.sectionId)}</p>
            {detail.urgency ? <p>Urgence : {detail.urgency.motive} — poids {detail.urgency.weight}</p> : null}
            <Table caption="Suivi par opération" headers={['Code', 'État', 'Charge', 'Reste', 'Version', 'Dernier avancement']}>
              {detail.operations.map(operation => (
                <tr key={operation.operationId}>
                  <td>{operation.code}</td><td>{operation.state}</td><td>{operation.durationSeconds} s</td><td>{operation.remainingSeconds} s</td><td>{operation.lockVersion}</td>
                  <td>{operation.lastProgress ? `${operation.lastProgress.origin} — ${operation.lastProgress.motive} — ${formatDateTime(operation.lastProgress.at, timezoneForSection(detail.sectionId))}` : 'Aucun'}</td>
                </tr>
              ))}
            </Table>
            <CommandForm title="Saisir ou corriger l’avancement" permission="work-order.progress" permissions={data.permissions} build={form => {
              const operation = parseVersioned(stringValue(form, 'operation'))
              return {
                schemaVersion: 1,
                kind: 'work-order.progress',
                reason: stringValue(form, 'reason'),
                operationId: operation.id,
                expectedVersion: operation.version,
                quantityConforme: numberValue(form, 'quantityConforme'),
                resteAFaire: optionalValue(form, 'resteAFaire') ? numberValue(form, 'resteAFaire') : undefined,
                at: stringValue(form, 'at'),
                completedPhases: form.getAll('completedPhases').map(String),
                occupied: form.get('occupied') === 'on' ? true : undefined,
                occupancyCertain: form.get('occupancyCertain') === 'on' ? true : form.get('occupied') === 'on' ? false : undefined,
                workStartedAt: optionalValue(form, 'workStartedAt'),
              }
            }}>
              <SelectField label="Opération et version" name="operation" options={detail.operations.map(operation => ({ value: `${operation.operationId}:${operation.lockVersion}`, label: `${operation.code} (v${operation.lockVersion})` }))} />
              <label>Quantité conforme<input name="quantityConforme" type="number" min="0" step="any" required /></label>
              <label>Reste validé en secondes (facultatif)<input name="resteAFaire" type="number" min="0" step="1" /></label>
              <label>Horodatage ISO<input name="at" required /></label>
              <label>Début du travail ISO<input name="workStartedAt" /></label>
              <fieldset><legend>Phases déjà réalisées</legend>
                <label className="inline"><input type="checkbox" name="completedPhases" value="setup" />Réglage</label>
                <label className="inline"><input type="checkbox" name="completedPhases" value="startup" />Démarrage</label>
                <label className="inline"><input type="checkbox" name="completedPhases" value="run" />Marche</label>
              </fieldset>
              <label className="inline"><input type="checkbox" name="occupied" />Occupation déclarée</label>
              <label className="inline"><input type="checkbox" name="occupancyCertain" />Occupation certaine (sinon incertaine et conservative)</label>
            </CommandForm>
          </section>
        ) : null}
      </section>

      <section id="utilisateurs">
        <h2>Utilisateurs et droits</h2>
        {isGlobal ? (
          <div className="grid cards">
            <CommandForm title="Créer un utilisateur" permission="admin.users" permissions={data.permissions} resetOnSuccess build={form => ({
              schemaVersion: 1,
              kind: 'user.create',
              reason: stringValue(form, 'reason'),
              email: stringValue(form, 'email'),
              displayName: stringValue(form, 'displayName'),
              password: stringValue(form, 'password'),
              roleCode: stringValue(form, 'roleCode'),
              scope: parseScope(stringValue(form, 'scope')),
            })}>
              <label>Adresse électronique<input name="email" type="email" required /></label>
              <label>Nom affiché<input name="displayName" required /></label>
              <label>Mot de passe initial à transmettre sécuritairement<input name="password" type="password" minLength={12} required autoComplete="new-password" /></label>
              <label>Rôle<select name="roleCode"><option value="admin">Administrateur</option><option value="ordonnanceur">Ordonnanceur</option><option value="superviseur">Superviseur</option><option value="lecteur">Lecteur</option></select></label>
              <SelectField label="Portée" name="scope" options={scopeOptions} />
            </CommandForm>
            <CommandForm title="Attribuer ou retirer un rôle" permission="admin.users" permissions={data.permissions} build={form => {
              const user = parseVersioned(stringValue(form, 'user'))
              return {
                schemaVersion: 1,
                kind: form.get('action') === 'grant' ? 'user.role.grant' : 'user.role.revoke',
                reason: stringValue(form, 'reason'),
                userId: user.id,
                expectedVersion: user.version,
                roleCode: stringValue(form, 'roleCode'),
                scope: parseScope(stringValue(form, 'scope')),
              }
            }}>
              <SelectField label="Utilisateur" name="user" options={userOptions} />
              <label>Action<select name="action"><option value="grant">Attribuer</option><option value="revoke">Retirer</option></select></label>
              <label>Rôle<select name="roleCode"><option value="admin">Administrateur</option><option value="ordonnanceur">Ordonnanceur</option><option value="superviseur">Superviseur</option><option value="lecteur">Lecteur</option></select></label>
              <SelectField label="Portée" name="scope" options={scopeOptions} />
            </CommandForm>
            <CommandForm title="Désactiver ou réactiver un compte" permission="admin.users" permissions={data.permissions} build={form => {
              const user = parseVersioned(stringValue(form, 'user'))
              return {
                schemaVersion: 1,
                kind: 'user.disable',
                reason: stringValue(form, 'reason'),
                userId: user.id,
                expectedVersion: user.version,
                disabled: form.get('disabled') === 'on',
              }
            }}>
              <SelectField label="Compte et version" name="user" options={userOptions} />
              <label className="inline"><input type="checkbox" name="disabled" />Désactiver (non coché : réactiver)</label>
            </CommandForm>
            <CommandForm title="Réinitialiser le MFA" permission="admin.users" permissions={data.permissions} confirmMessage="Confirmer la réinitialisation MFA et la révocation des sessions ?" build={form => {
              const user = parseVersioned(stringValue(form, 'user'))
              return {
                schemaVersion: 1,
                kind: 'user.mfa.reset',
                reason: stringValue(form, 'reason'),
                userId: user.id,
                expectedVersion: user.version,
              }
            }}>
              <SelectField label="Compte et version" name="user" options={userOptions} />
            </CommandForm>
          </div>
        ) : null}
        <Table caption="Comptes et droits effectifs dans ce périmètre — dates UTC" headers={['Compte', 'État', 'Rôle et portée', 'Droits effectifs']}>
          {data.users.flatMap(user => user.assignments.map((assignment, index) => (
            <tr key={`${user.userId}-${index}`}>
              <td>{user.displayName}<br />{user.email}</td>
              <td>{user.disabledAt ? `Désactivé le ${formatDateTime(user.disabledAt, 'UTC')}` : 'Actif'}</td>
              <td>{assignment.roleCode} — {assignment.scope.kind}:{assignment.scope.refId.slice(0, 8)}</td>
              <td>{assignment.permissions.join(', ') || 'Aucun'}</td>
            </tr>
          )))}
        </Table>
      </section>

      <section id="profils">
        <h2>Profils, simulations et audit</h2>
        <p>Les paramètres de section utilisent les versions de profil disponibles. Les scénarios, leur comparaison et la restauration se pilotent depuis le Gantt de la section avec les permissions courantes.</p>
        <Table caption="Versions de profils disponibles" headers={['Section', 'Code', 'Version', 'Gel (s)', 'Limitée (s)', 'Création']}>
          {data.profiles.map(profile => (
            <tr key={profile.id}>
              <td>{data.sections.find(section => section.id === profile.sectionId)?.code ?? profile.sectionId.slice(0, 8)}</td>
              <td>{profile.code}</td><td>{profile.version}</td><td>{profile.zones.frozenUntilSeconds}</td><td>{profile.zones.limitedUntilSeconds}</td><td>{formatDateTime(profile.createdAt, timezoneForSection(profile.sectionId))}</td>
            </tr>
          ))}
        </Table>
        <Table caption="Effet des modifications sur les simulations" headers={['Simulation', 'Section', 'Cycle', 'Mise à jour']}>
          {data.simulations.map(simulation => (
            <tr key={simulation.id}>
              <td>{simulation.label || simulation.id.slice(0, 8)}</td>
              <td>{data.sections.find(section => section.id === simulation.sectionId)?.code ?? simulation.sectionId.slice(0, 8)}</td>
              <td><strong>{simulation.cycle}</strong></td>
              <td>{formatDateTime(simulation.updatedAt, timezoneForSection(simulation.sectionId))}</td>
            </tr>
          ))}
        </Table>
        <Table caption="Journal d’audit en ajout seul — fuseau de la portée, UTC pour le global" headers={['Date', 'Action', 'Entité', 'Portée', 'Résultat', 'Motif']}>
          {data.audit.map(event => (
            <tr key={event.id}>
              <td>{formatDateTime(event.occurredAt, timezoneForScope(event.scope))}</td><td>{event.action}</td><td>{event.entity}</td><td>{event.scope}</td><td>{event.result}</td><td>{event.motive}</td>
            </tr>
          ))}
        </Table>
      </section>
    </main>
  )
}

export function AdministrationConsole(props: Props) {
  return <AdministrationConsoleInner {...props} />
}
