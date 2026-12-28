'use client'

import Link from 'next/link'

import type { lireResourceAdministration } from '@mespa/persistence'

import {
  CommandForm,
  formatDateTime,
  numberValue,
  optionalValue,
  stringValue,
} from './command-form'

type ResourceData = Awaited<ReturnType<typeof lireResourceAdministration>>

export function ResourceConsole({ data }: { data: ResourceData }) {
  const { resource, site, section } = data
  return (
    <main>
        <Link href="/">Retour à l’accueil</Link>
        <h1>Ressource {resource.code}</h1>
        <p>Site {site.code} · section {section.code} — {section.name} · fuseau {site.timezone}</p>
        <p className="permissions"><strong>Droits effectifs :</strong> {data.permissions.join(', ') || 'aucun'}</p>
        <section className="card">
          <h2>État et slots</h2>
          <p>Type {resource.kind} · version {resource.lockVersion} · {resource.disabledAt ? `désactivée le ${formatDateTime(resource.disabledAt, site.timezone)}` : 'active'}</p>
          <p>Validité : {resource.validFrom ? formatDateTime(resource.validFrom, site.timezone) : 'sans début'} → {resource.validTo ? formatDateTime(resource.validTo, site.timezone) : 'sans fin'}</p>
          {resource.slots.length > 0 ? (
            <div className="table-scroll">
              <table>
                <caption>Slots de cette ressource uniquement</caption>
                <thead><tr><th scope="col">Libellé</th><th scope="col">Version</th><th scope="col">État</th></tr></thead>
                <tbody>{resource.slots.map(slot => (
                  <tr key={slot.id}>
                    <td>{slot.label}</td><td>{slot.lockVersion}</td><td>{slot.disabledAt ? `Désactivé le ${formatDateTime(slot.disabledAt, site.timezone)}` : 'Actif'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className="empty">Aucun slot dans cette ressource. Un administrateur de section doit en créer un.</p>}
        </section>
        <CommandForm
          key={resource.lockVersion}
          title="Modifier cette ressource"
          permission="admin.organization.write"
          permissions={data.permissions}
          confirmMessage="Confirmer la modification versionnée de cette ressource ?"
          build={form => ({
            schemaVersion: 1,
            kind: 'resource.update',
            reason: stringValue(form, 'reason'),
            resourceId: stringValue(form, 'resourceId'),
            expectedVersion: numberValue(form, 'expectedVersion'),
            code: stringValue(form, 'code'),
            disabledAt: form.get('reactivate') === 'on' ? null : optionalValue(form, 'disabledAt'),
            validFrom: form.get('clearValidFrom') === 'on' ? null : optionalValue(form, 'validFrom'),
            validTo: form.get('clearValidTo') === 'on' ? null : optionalValue(form, 'validTo'),
          })}
        >
          <input type="hidden" name="resourceId" value={resource.id} />
          <input type="hidden" name="expectedVersion" value={resource.lockVersion} />
          <label>Code<input name="code" required defaultValue={resource.code} pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" /></label>
          <label>Désactivation datée ISO 8601<input name="disabledAt" /></label>
          <label className="inline"><input type="checkbox" name="reactivate" />Réactiver explicitement</label>
          <label>Début de validité ISO 8601<input name="validFrom" /></label>
          <label className="inline"><input type="checkbox" name="clearValidFrom" />Effacer explicitement le début de validité</label>
          <label>Fin de validité ISO 8601<input name="validTo" /></label>
          <label className="inline"><input type="checkbox" name="clearValidTo" />Effacer explicitement la fin de validité</label>
        </CommandForm>
        <section>
          <h2>Audit de cette ressource</h2>
          {data.audit.length > 0 ? (
            <div className="table-scroll">
              <table>
                <caption>Événements de portée ressource uniquement</caption>
                <thead><tr><th scope="col">Date</th><th scope="col">Action</th><th scope="col">Résultat</th><th scope="col">Motif</th></tr></thead>
                <tbody>{data.audit.map(event => (
                  <tr key={event.id}>
                    <td>{formatDateTime(event.occurredAt, site.timezone)}</td><td>{event.action}</td><td>{event.result}</td><td>{event.motive}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className="empty">Aucun événement d’audit dans cette portée ressource.</p>}
        </section>
    </main>
  )
}
