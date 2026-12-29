import { z } from 'zod'

import { IsoTimestamp, SchemaVersion, Timezone, Uuid } from './common.js'

const Code = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 'code local invalide')
const Label = z.string().trim().min(1).max(200)
const Reason = z.string().trim().min(1).max(1000)
const Email = z.string().trim().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'adresse électronique invalide').transform(value => value.toLowerCase())
const Password = z.string().min(12).max(128)
const TotpCode = z.string().regex(/^\d{6}$/, 'code MFA à six chiffres attendu')
const LocalTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'horaire HH:MM attendu')
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date AAAA-MM-JJ attendue').refine(value => {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(Date.UTC(year!, month! - 1, day!)).toISOString().slice(0, 10) === value
}, 'date locale inexistante')
const RoleCode = z.enum(['admin', 'ordonnanceur', 'superviseur', 'lecteur'])
const Scope = z.strictObject({
  kind: z.enum(['site', 'section', 'resource']),
  refId: Uuid,
})
const CommandBase = {
  schemaVersion: SchemaVersion,
  reason: Reason,
}

export const BootstrapLocal = z.strictObject({
  schemaVersion: SchemaVersion,
  email: Email,
  displayName: Label,
  password: Password,
  siteCode: Code,
  timezone: Timezone,
})

export const LoginLocal = z.strictObject({
  schemaVersion: SchemaVersion,
  email: Email,
  password: Password,
  totpCode: TotpCode.optional(),
})

export const MfaEnrollment = z.strictObject({
  schemaVersion: SchemaVersion,
  code: TotpCode,
})

export const LogoutLocal = z.strictObject({
  schemaVersion: SchemaVersion,
})

const ShiftInput = z.strictObject({
  daysOfWeek: z.array(z.int().min(1).max(7)).min(1).max(7).refine(value => new Set(value).size === value.length, 'jours dupliqués'),
  startLocal: LocalTime,
  endLocal: LocalTime,
})

const CalendarExceptionInput = z.strictObject({
  kind: z.enum(['closure', 'maintenance']),
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  label: Label,
})

const RoutingStepInput = z.strictObject({
  code: Code,
  position: z.int().positive(),
  quantityReference: z.number().positive(),
  quantityUnit: z.string().trim().min(1).max(40),
  rawTimeSeconds: z.int().nonnegative(),
  rawTimeUnit: z.literal('second'),
  setupSeconds: z.int().nonnegative(),
  startupSeconds: z.int().nonnegative(),
  efficiencyRatio: z.number().positive(),
  efficiencyUnit: z.literal('ratio'),
  interruptible: z.boolean(),
  pauseRule: z.enum(['AUCUNE', 'PAUSES_EXCLUES']),
  setupKey: z.string().trim().min(1).max(80).optional(),
  slotIds: z.array(Uuid).max(32).refine(value => new Set(value).size === value.length, 'slots dupliqués'),
  groupIds: z.array(Uuid).max(32).refine(value => new Set(value).size === value.length, 'groupes dupliqués').optional(),
  workforce: z.array(z.strictObject({
    poolId: Uuid,
    setup: z.int().nonnegative(),
    startup: z.int().nonnegative(),
    run: z.int().nonnegative(),
  })).max(32).default([]),
  predecessors: z.array(z.strictObject({
    code: Code,
    delaySeconds: z.int().nonnegative(),
    delayUnit: z.literal('second'),
    maxDelaySeconds: z.int().nonnegative().optional(),
  })).max(32).default([]),
})

const commands = [
  z.strictObject({
    ...CommandBase,
    kind: z.literal('site.create'),
    code: Code,
    timezone: Timezone,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('section.create'),
    siteId: Uuid,
    code: Code,
    name: Label,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('resource.create'),
    sectionId: Uuid,
    code: Code,
    resourceKind: z.enum(['machine', 'poste']),
    slots: z.array(z.strictObject({
      label: Label,
      initialSetupKey: z.string().trim().min(1).max(80).optional(),
    })).min(1).max(16),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('resource.update'),
    resourceId: Uuid,
    expectedVersion: z.int().positive(),
    code: Code,
    disabledAt: IsoTimestamp.nullable().optional(),
    validFrom: IsoTimestamp.nullable().optional(),
    validTo: IsoTimestamp.nullable().optional(),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('resource-group.create'),
    sectionId: Uuid,
    code: Code,
    slotIds: z.array(Uuid).min(1).max(64).refine(value => new Set(value).size === value.length, 'slots dupliqués'),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('calendar.create'),
    siteId: Uuid,
    label: Label,
    cycles: z.array(z.strictObject({
      label: Label,
      shifts: z.array(ShiftInput).min(1).max(32),
    })).min(1).max(16),
    exceptions: z.array(CalendarExceptionInput).max(100).default([]),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('calendar.assign'),
    calendarId: Uuid,
    cycleId: Uuid,
    resourceId: Uuid.optional(),
    poolId: Uuid.optional(),
    fromAt: IsoTimestamp,
    toAt: IsoTimestamp,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('calendar.exception'),
    calendarId: Uuid,
    exception: CalendarExceptionInput,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('workforce.create'),
    sectionId: Uuid,
    code: Code,
    windows: z.array(z.strictObject({
      startAt: IsoTimestamp,
      endAt: IsoTimestamp,
      headcount: z.int().nonnegative().max(100_000),
    })).min(1).max(500),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('workforce.share'),
    poolId: Uuid,
    sectionId: Uuid,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('routing.draft'),
    siteId: Uuid,
    articleCode: Code,
    unit: z.string().trim().min(1).max(40),
    revisionCode: Code,
    revisionVersion: z.int().positive(),
    routingCode: Code,
    routingVersion: z.int().positive(),
    validFrom: IsoTimestamp.optional(),
    validTo: IsoTimestamp.optional(),
    steps: z.array(RoutingStepInput).min(1).max(100),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('routing.publish'),
    routingId: Uuid,
    expectedVersion: z.int().positive(),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('work-order.create'),
    sectionId: Uuid,
    articleRevisionId: Uuid,
    quantity: z.number().positive(),
    unit: z.string().trim().min(1).max(40),
    dueAt: IsoTimestamp.optional(),
    externalRef: z.strictObject({
      source: Code,
      number: z.string().trim().min(1).max(120),
      sequence: z.string().trim().min(1).max(80).optional(),
    }).optional(),
    urgency: z.strictObject({
      motive: Reason,
      weight: z.int().positive().max(100),
      validUntil: IsoTimestamp.optional(),
    }).optional(),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('work-order.release'),
    workOrderId: Uuid,
    expectedVersion: z.int().positive(),
    confirmation: z.literal(true),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('work-order.progress'),
    operationId: Uuid,
    expectedVersion: z.int().positive(),
    quantityConforme: z.number().nonnegative(),
    resteAFaire: z.int().nonnegative().optional(),
    at: IsoTimestamp,
    completedPhases: z.array(z.enum(['setup', 'startup', 'run'])).max(3).refine(value => new Set(value).size === value.length, 'phases dupliquées').default([]),
    occupied: z.boolean().optional(),
    occupancyCertain: z.boolean().optional(),
    workStartedAt: IsoTimestamp.optional(),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('user.create'),
    email: Email,
    displayName: Label,
    password: Password,
    roleCode: RoleCode,
    scope: Scope,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('user.role.grant'),
    userId: Uuid,
    expectedVersion: z.int().positive(),
    roleCode: RoleCode,
    scope: Scope,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('user.role.revoke'),
    userId: Uuid,
    expectedVersion: z.int().positive(),
    roleCode: RoleCode,
    scope: Scope,
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('user.disable'),
    userId: Uuid,
    expectedVersion: z.int().positive(),
    disabled: z.boolean(),
  }),
  z.strictObject({
    ...CommandBase,
    kind: z.literal('user.mfa.reset'),
    userId: Uuid,
    expectedVersion: z.int().positive(),
  }),
] as const

export const AdminCommand = z.discriminatedUnion('kind', commands).superRefine((command, context) => {
  if (command.kind === 'routing.draft') {
    command.steps.forEach((step, index) => {
      if (step.slotIds.length + (step.groupIds?.length ?? 0) === 0) {
        context.addIssue({ code: 'custom', path: ['steps', index, 'slotIds'], message: 'au moins un slot ou groupe est requis' })
      }
    })
  }
  const interval = (startAt: string, endAt: string, path: (string | number)[]) => {
    if (Date.parse(endAt) <= Date.parse(startAt)) {
      context.addIssue({ code: 'custom', path, message: 'la fin doit être postérieure au début' })
    }
  }
  if (command.kind === 'calendar.assign') {
    if ((command.resourceId === undefined) === (command.poolId === undefined)) {
      context.addIssue({ code: 'custom', path: ['resourceId'], message: 'une ressource ou un groupe, jamais les deux, est requis' })
    }
    interval(command.fromAt, command.toAt, ['toAt'])
  }
  if (command.kind === 'calendar.exception') interval(command.exception.startAt, command.exception.endAt, ['exception', 'endAt'])
  if (command.kind === 'workforce.create') {
    command.windows.forEach((window, index) => interval(window.startAt, window.endAt, ['windows', index, 'endAt']))
  }
  if (command.kind === 'routing.draft' && command.validFrom && command.validTo) {
    interval(command.validFrom, command.validTo, ['validTo'])
  }
  if (command.kind === 'resource.update' && command.validFrom && command.validTo) {
    interval(command.validFrom, command.validTo, ['validTo'])
  }
  if (command.kind === 'work-order.progress' && command.occupancyCertain !== undefined && command.occupied === undefined) {
    context.addIssue({ code: 'custom', path: ['occupied'], message: 'la certitude suppose une occupation déclarée' })
  }
})

export const ReleasePreviewQuery = z.strictObject({
  schemaVersion: SchemaVersion,
  workOrderId: Uuid,
})

export const CalendarPreviewQuery = z.strictObject({
  schemaVersion: SchemaVersion,
  sectionId: Uuid,
  resourceId: Uuid,
  poolId: Uuid,
  date: LocalDate,
})

export type AdminCommand = z.infer<typeof AdminCommand>
export type BootstrapLocal = z.infer<typeof BootstrapLocal>
export type LoginLocal = z.infer<typeof LoginLocal>
export type RoutingStepInput = z.infer<typeof RoutingStepInput>
export type CalendarPreviewQuery = z.infer<typeof CalendarPreviewQuery>
export type ReleasePreviewQuery = z.infer<typeof ReleasePreviewQuery>
