import { expect, type Locator, type Page, type Response } from '@playwright/test'
import { totpAt } from '@mespa/application'

import type { E2ERuntime } from './e2e-02-runtime'

interface AuthBody {
  status?: string
  userId?: string
  siteId?: string
  user?: { id: string }
}

export class Authenticator {
  private readonly secrets = new Map<string, string>()

  constructor(private readonly runtime: E2ERuntime) {}

  async bootstrap(page: Page, email: string, siteCode: string): Promise<{ userId: string; siteId: string }> {
    await page.goto(`${this.runtime.baseURL}/`)
    await page.getByLabel('Adresse électronique').fill(email)
    await page.getByLabel('Nom affiché').fill('Administratrice E2E fictive')
    await page.getByLabel('Code du site initial').fill(siteCode)
    await page.getByLabel('Fuseau du site').fill('Europe/Paris')
    await page.getByLabel('Mot de passe', { exact: true }).fill(this.runtime.userPassword)
    const waiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/bootstrap'))
    await page.getByRole('button', { name: 'Créer l’administrateur' }).click()
    const response = await waiting
    expect(response.status()).toBe(201)
    const body = await response.json() as AuthBody
    if (!body.userId || !body.siteId) throw new Error('amorçage sans identifiants')
    const userId = await this.completeMfa(page, email)
    return { userId, siteId: body.siteId }
  }

  async login(page: Page, email: string): Promise<string> {
    await page.goto(`${this.runtime.baseURL}/connexion`)
    await page.getByLabel('Adresse électronique').fill(email)
    await page.getByLabel('Mot de passe', { exact: true }).fill(this.runtime.userPassword)
    const knownSecret = this.secrets.get(email)
    if (knownSecret) await page.getByLabel('Code MFA si déjà enrôlé').fill(totpAt(knownSecret, Date.now()))
    const waiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/login'))
    await page.getByRole('button', { name: 'Se connecter' }).click()
    const response = await waiting
    expect(response.status()).toBe(200)
    const body = await response.json() as AuthBody
    if (body.status === 'AUTHENTICATED') {
      if (!body.user?.id) throw new Error('connexion sans utilisateur')
      await page.waitForURL(/\/administration$/)
      return body.user.id
    }
    return this.completeMfa(page, email)
  }

  private async completeMfa(page: Page, email: string): Promise<string> {
    const secret = await page.getByLabel('Clé manuelle').inputValue()
    this.secrets.set(email, secret)
    await page.getByLabel('Code MFA à six chiffres').fill(totpAt(secret, Date.now()))
    const waiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/mfa'))
    await page.getByRole('button', { name: 'Valider le MFA' }).click()
    const response = await waiting
    expect(response.status()).toBe(200)
    const body = await response.json() as AuthBody
    if (!body.user?.id) throw new Error('MFA sans utilisateur')
    await page.waitForURL(/\/administration$/)
    return body.user.id
  }
}

export class AdminUI {
  constructor(readonly page: Page) {}

  card(title: string): Locator {
    return this.page.locator('section.card').filter({
      has: this.page.getByRole('heading', { name: title, exact: true }),
    }).last()
  }

  formCard(title: string): Locator {
    return this.page.locator('form.card').filter({
      has: this.page.getByRole('heading', { name: title, exact: true }),
    }).last()
  }

  async setFields(card: Locator, values: Record<string, string | string[]>): Promise<void> {
    for (const [name, value] of Object.entries(values)) {
      const field = card.locator(`[name="${name}"]`)
      const tag = await field.evaluate(element => element.tagName)
      if (tag === 'SELECT') {
        await field.selectOption(Array.isArray(value) ? value.map(label => ({ label })) : { label: value })
      } else {
        await field.fill(Array.isArray(value) ? value.join('\n') : value)
      }
    }
  }

  async submit<T = Record<string, unknown>>(title: string, expectedStatus = 200): Promise<T> {
    const card = this.card(title)
    const waiting = this.page.waitForResponse(response => response.url().includes('/api/v1/administration/commands') && response.request().method() === 'POST')
    await card.getByRole('button', { name: 'Enregistrer', exact: true }).click()
    const response = await waiting
    if (response.status() !== expectedStatus) throw new Error(`commande ${title} refusée (${response.status()}): ${await response.text()}`)
    const body = await response.json() as { result: T }
    await this.page.waitForLoadState('networkidle')
    return body.result
  }

  async releasePreview(orderLabel: string): Promise<{ totalSeconds: number; operations: { code: string; totalSeconds: number }[] }> {
    const form = this.formCard('Prévisualiser la libération')
    await this.setFields(form, { order: orderLabel })
    const waiting = this.page.waitForResponse(response => response.url().includes('/api/v1/administration/release-preview'))
    await form.getByRole('button', { name: 'Calculer la charge serveur' }).click()
    const response = await waiting
    expect(response.status()).toBe(200)
    const body = await response.json() as { result: { totalSeconds: number; operations: { code: string; totalSeconds: number }[] } }
    return body.result
  }

  async confirmRelease(reason: string): Promise<{ operationIds: string[]; totalSeconds: number; workOrderId: string }> {
    const card = this.card('Confirmer la libération')
    await card.locator('[name="confirmation"]').check()
    await card.locator('[name="reason"]').fill(reason)
    return this.submit('Confirmer la libération')
  }
}

export async function responseJson(response: Response): Promise<unknown> {
  return response.json() as Promise<unknown>
}
