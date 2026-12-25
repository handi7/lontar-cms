import { SYSTEM_FIELDS, UPLOAD_SYSTEM_FIELDS } from '../client/system-fields'
import type {
  ArrayField,
  Block,
  BlocksField,
  CodeField,
  CollapsibleField,
  Field,
  GroupField,
  JoinField,
  JsonField,
  NumberField,
  PointField,
  RadioField,
  RelationshipField,
  RowField,
  SlugField,
  Tab,
  TabsField,
  TextareaField,
  TextField,
  UploadField,
} from '../fields/types'
import { flattenFields, isLayoutField } from '../fields/flatten'
import type { DatabaseAdapter } from '../database/adapter'
import { validateSort, validateWhere } from '../query/validator'
import { at, atItem, formatIssue, issue, under, type ConfigIssue } from './issues'
import type {
  CollectionConfig,
  Config,
  GlobalConfig,
  LocalizationConfig,
  PaginationConfig,
} from './types'
import { validateAdminConfig } from './validate-admin'
import { validateActions } from './validate-actions'
import { validateEndpoints } from './validate-endpoints'
import { validateOpenApi } from './validate-openapi'
import { nestedFields, validateShape } from './validate-shape'

const SLUG = /^[a-z][a-z0-9-]*$/
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Converts a kebab-case or snake-case slug to a camelCase JavaScript identifier.
 * Matches the identifier generation used by Drizzle schema generators.
 */
export function slugToIdentifier(slug: string): string {
  return slug.replace(/[-_]([a-z0-9])/g, (_, char: string) => char.toUpperCase())
}

/** Slugs that would collide with fixed API routes or auth tables. */
export const RESERVED_SLUGS = new Set([
  'globals',
  'auth',
  'user',
  'session',
  'account',
  'verification',
  'apikey',
  'rateLimit',
  'rate-limit',
  'ratelimit',
])

/** Generated schema identifiers that would collide with fixed API routes or auth tables. */
export const RESERVED_IDENTIFIERS = new Set([
  'globals',
  'auth',
  'user',
  'session',
  'account',
  'verification',
  'apikey',
  'rateLimit',
])
const SYSTEM_FIELD_NAMES = new Set<string>(SYSTEM_FIELDS)
const UPLOAD_SYSTEM_FIELD_NAMES = new Set<string>(UPLOAD_SYSTEM_FIELDS)
const TEXT_LIKE_FIELD_TYPES = new Set(['text', 'textarea', 'email', 'select'])
/**
 * Default MySQL VARCHAR limit.
 * @deprecated Sourced from `adapter.maxStringLength` per ADR 0025.
 */
export const MAX_VARCHAR_LENGTH = 16383

export class LontarConfigError extends Error {
  /** Every problem as one line of text, starting with its path. */
  readonly issues: readonly string[]
  /** The same problems, with the path and the message apart. */
  readonly details: readonly ConfigIssue[]

  constructor(issues: readonly (string | ConfigIssue)[]) {
    const details = issues.map((item) => (typeof item === 'string' ? issue('', item) : item))
    const lines = details.map(formatIssue)
    super(`Invalid Lontar config:\n${lines.map((line) => `  - ${line}`).join('\n')}`)
    this.name = 'LontarConfigError'
    this.issues = lines
    this.details = details
  }
}

/**
 * Validates the config and returns it unchanged. Every problem is reported in a
 * single LontarConfigError, so a broken config is fixed in one pass.
 */
export function defineConfig<C extends Config>(config: C): C {
  const issues = validateConfig(config)
  if (issues.length > 0) throw new LontarConfigError(issues)
  if (config.localization && config.db) {
    config.db.localization = config.localization
  }
  return config
}

function validateConfig(config: Config): ConfigIssue[] {
  const issues = validateSecret(config.secret)
  issues.push(...validateAuth(config.auth))
  issues.push(...validatePagination('', config.pagination))
  issues.push(...validateOpenApi(config.openapi))
  const { issues: localizationIssues, hasLocalization } = validateLocalization(config.localization)
  issues.push(...localizationIssues)
  // The checks below read into collections and fields, so they need those to have the right shape.
  const shapeIssues = validateShape(config)
  if (shapeIssues.length > 0) return [...issues, ...shapeIssues]
  const { issues: collectionIssues, collectionMap } = validateCollections(
    config.collections,
    config.db,
    hasLocalization,
    config.localization,
  )
  issues.push(...collectionIssues)
  issues.push(...validateGlobals(config.globals, collectionMap, config.db, hasLocalization))
  issues.push(...validateStorage(config))
  issues.push(...validateRootWebhooks(config.webhooks, collectionMap, config.globals))
  issues.push(...validateEndpoints(config))
  issues.push(...validateAdminConfig(config))
  return issues
}

const LOCALE_CODE_REGEX = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4})?$/

function isValidLocaleCode(code: string): boolean {
  return LOCALE_CODE_REGEX.test(code) && code.length <= 10 && !code.includes('_')
}

function validateStringLocale(code: string, raw: string, validCodes: Set<string>): ConfigIssue[] {
  if (!code || !isValidLocaleCode(code)) {
    return [
      issue(
        'localization.locales',
        `Locale code "${raw}" is invalid. Codes must match format (e.g. "en", "id", "en-US", "zh-CN") and be at most 10 characters without underscores.`,
      ),
    ]
  }
  if (validCodes.has(code)) {
    return [
      issue('localization.locales', `Duplicate locale code "${code}" in localization.locales.`),
    ]
  }
  validCodes.add(code)
  return []
}

function validateObjectLocale(
  obj: Record<string, unknown>,
  validCodes: Set<string>,
): ConfigIssue[] {
  const code = typeof obj.code === 'string' ? obj.code.trim() : ''
  const issues = validateStringLocale(code, String(obj.code), validCodes)
  if (issues.length > 0) return issues
  if (obj.label !== undefined && (typeof obj.label !== 'string' || !obj.label.trim())) {
    return [
      issue('localization.locales', `Locale label for code "${code}" must be a non-empty string.`),
    ]
  }
  return []
}

function validateLocaleItem(item: unknown, validCodes: Set<string>): ConfigIssue[] {
  if (typeof item === 'string') {
    return validateStringLocale(item.trim(), item, validCodes)
  }

  if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
    return validateObjectLocale(item as Record<string, unknown>, validCodes)
  }

  return [
    issue(
      'localization.locales',
      'Each locale in `localization.locales` must be a string code or { code, label } object.',
    ),
  ]
}

function validateLocaleList(locales: unknown): { issues: ConfigIssue[]; validCodes: Set<string> } {
  if (!Array.isArray(locales)) {
    return {
      issues: [
        issue(
          'localization.locales',
          '`localization.locales` must be an array of locale codes or locale objects.',
        ),
      ],
      validCodes: new Set(),
    }
  }
  if (locales.length === 0) {
    return {
      issues: [
        issue('localization.locales', '`localization.locales` must contain at least one locale.'),
      ],
      validCodes: new Set(),
    }
  }
  const issues: ConfigIssue[] = []
  const validCodes = new Set<string>()
  for (const item of locales) {
    issues.push(...validateLocaleItem(item, validCodes))
  }
  return { issues, validCodes }
}

function validateDefaultLocale(defaultLocale: unknown, validCodes: Set<string>): ConfigIssue[] {
  if (typeof defaultLocale !== 'string' || !defaultLocale.trim()) {
    return [
      issue(
        'localization.defaultLocale',
        '`localization.defaultLocale` must be a non-empty string.',
      ),
    ]
  }
  if (validCodes.size > 0 && !validCodes.has(defaultLocale)) {
    return [
      issue(
        'localization.defaultLocale',
        `Default locale "${defaultLocale}" is not in localization.locales.`,
      ),
    ]
  }
  return []
}

function validateLocalization(localization: unknown): {
  issues: ConfigIssue[]
  hasLocalization: boolean
} {
  if (localization === undefined) {
    return { issues: [], hasLocalization: false }
  }
  if (typeof localization !== 'object' || localization === null || Array.isArray(localization)) {
    return {
      issues: [issue('localization', '`localization` must be an object.')],
      hasLocalization: true,
    }
  }
  const loc = localization as Record<string, unknown>
  const { issues, validCodes } = validateLocaleList(loc.locales)
  issues.push(...validateDefaultLocale(loc.defaultLocale, validCodes))

  if (loc.fallback !== undefined && typeof loc.fallback !== 'boolean') {
    issues.push(issue('localization.fallback', '`localization.fallback` must be a boolean.'))
  }

  return { issues, hasLocalization: true }
}

function validateStorage(config: Config): ConfigIssue[] {
  const hasUpload = config.collections.some((c) => Boolean(c.upload))
  if (hasUpload && !config.storage) {
    return [
      issue(
        'storage',
        'A collection has `upload` enabled, but no `storage` adapter was provided in defineConfig({ storage: ... }).',
      ),
    ]
  }
  return []
}

function validateSecret(secret: unknown): ConfigIssue[] {
  if (typeof secret === 'string' && secret.length > 0) return []
  return [
    issue(
      'secret',
      '`secret` must be a non-empty string. Check that the environment variable it reads is set.',
    ),
  ]
}

function validateRoleList(roles: unknown): { issues: ConfigIssue[]; effectiveRoles: string[] } {
  if (roles === undefined) {
    return { issues: [], effectiveRoles: ['admin', 'editor'] }
  }
  if (!Array.isArray(roles)) {
    return {
      issues: [issue('auth.roles', '`auth.roles` must be an array of role name strings.')],
      effectiveRoles: [],
    }
  }
  if (roles.length === 0) {
    return {
      issues: [issue('auth.roles', '`auth.roles` must contain at least one role.')],
      effectiveRoles: [],
    }
  }
  const issues: ConfigIssue[] = []
  const seen = new Set<string>()
  const validatedRoles: string[] = []
  for (const role of roles) {
    if (typeof role !== 'string' || !role.trim()) {
      issues.push(issue('auth.roles', 'Each role in `auth.roles` must be a non-empty string.'))
    } else if (seen.has(role)) {
      issues.push(issue('auth.roles', `Role "${role}" is duplicated in auth.roles.`))
    } else {
      seen.add(role)
      validatedRoles.push(role)
    }
  }
  return { issues, effectiveRoles: validatedRoles }
}

function validateDefaultRole(
  defaultRole: unknown,
  roles: string[],
  rolesProvided: boolean,
): ConfigIssue[] {
  if (defaultRole !== undefined) {
    if (typeof defaultRole !== 'string' || !defaultRole.trim()) {
      return [issue('auth.defaultRole', '`auth.defaultRole` must be a non-empty string.')]
    }
    if (!roles.includes(defaultRole)) {
      return [issue('auth.defaultRole', `Default role "${defaultRole}" is not in auth.roles.`)]
    }
    return []
  }
  if (rolesProvided && !roles.includes('editor')) {
    return [
      issue(
        'auth.defaultRole',
        'Default role "editor" is not in auth.roles. Specify auth.defaultRole.',
      ),
    ]
  }
  return []
}

function validateAdminRole(
  adminRole: unknown,
  roles: string[],
  rolesProvided: boolean,
): ConfigIssue[] {
  if (adminRole !== undefined) {
    if (typeof adminRole !== 'string' || !adminRole.trim()) {
      return [issue('auth.adminRole', '`auth.adminRole` must be a non-empty string.')]
    }
    if (!roles.includes(adminRole)) {
      return [issue('auth.adminRole', `Admin role "${adminRole}" is not in auth.roles.`)]
    }
    return []
  }
  if (rolesProvided && !roles.includes('admin')) {
    return [
      issue('auth.adminRole', 'Admin role "admin" is not in auth.roles. Specify auth.adminRole.'),
    ]
  }
  return []
}

function validateAuth(auth: Config['auth']): ConfigIssue[] {
  if (auth === undefined) return []
  if (typeof auth !== 'object' || auth === null || Array.isArray(auth)) {
    return [issue('auth', '`auth` must be an object.')]
  }
  const { issues, effectiveRoles } = validateRoleList(auth.roles)
  const rolesProvided = auth.roles !== undefined
  issues.push(...validateDefaultRole(auth.defaultRole, effectiveRoles, rolesProvided))
  issues.push(...validateAdminRole(auth.adminRole, effectiveRoles, rolesProvided))
  return issues
}

function slugPath(kind: 'Collection' | 'Global', slug: string): string {
  return `${at(kind === 'Collection' ? 'collections' : 'globals', slug)}.slug`
}

function checkIdentifierCollision(
  identifiers: Map<string, string>,
  slug: string,
  kind: 'Collection' | 'Global',
): ConfigIssue[] {
  const identifier = slugToIdentifier(slug)
  const existing = identifiers.get(identifier)
  if (existing && existing !== slug) {
    return [
      issue(
        slugPath(kind, slug),
        `${kind} slug "${slug}" generates identifier "${identifier}" which collides with "${existing}".`,
      ),
    ]
  }
  identifiers.set(identifier, slug)
  return []
}

function validateCollections(
  collections: readonly CollectionConfig[],
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  localization?: LocalizationConfig,
): {
  issues: ConfigIssue[]
  collectionMap: Map<string, CollectionConfig>
} {
  const issues: ConfigIssue[] = []
  const slugs = new Set<string>()
  const identifiers = new Map<string, string>()
  const collectionMap = new Map<string, CollectionConfig>()
  for (const collection of collections) {
    if (slugs.has(collection.slug)) {
      issues.push(
        issue(
          slugPath('Collection', collection.slug),
          `Collection slug "${collection.slug}" is used twice.`,
        ),
      )
    }
    slugs.add(collection.slug)
    issues.push(...checkIdentifierCollision(identifiers, collection.slug, 'Collection'))
    collectionMap.set(collection.slug, collection)
    issues.push(...validateCollection(collection, dbAdapter, hasLocalization))
  }
  for (const collection of collections) {
    issues.push(
      ...validateFieldTargets(
        `${at('collections', collection.slug)}.fields`,
        collection.fields,
        collectionMap,
        collection.slug,
        localization,
      ),
    )
  }
  return { issues, collectionMap }
}

function validateGlobals(
  globals: readonly GlobalConfig[] | undefined,
  collectionMap: Map<string, CollectionConfig>,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
): ConfigIssue[] {
  if (!globals) return []
  const issues: ConfigIssue[] = []
  const seen = new Set<string>()
  const identifiers = new Map<string, string>()
  for (const [slug] of collectionMap) {
    identifiers.set(slugToIdentifier(slug), slug)
  }
  for (const global of globals) {
    if (seen.has(global.slug)) {
      issues.push(
        issue(slugPath('Global', global.slug), `Global slug "${global.slug}" is used twice.`),
      )
    }
    if (collectionMap.has(global.slug)) {
      issues.push(
        issue(
          slugPath('Global', global.slug),
          `Global slug "${global.slug}" collides with a collection slug.`,
        ),
      )
    }
    issues.push(...checkIdentifierCollision(identifiers, global.slug, 'Global'))
    seen.add(global.slug)
    issues.push(...validateGlobal(global, dbAdapter, hasLocalization))
    issues.push(
      ...validateFieldTargets(`${at('globals', global.slug)}.fields`, global.fields, collectionMap),
    )
  }
  return issues
}

function validateFieldTarget(
  where: string,
  name: string,
  field: Field,
  collectionMap: Map<string, CollectionConfig>,
  currentCollectionSlug?: string,
  localization?: LocalizationConfig,
): ConfigIssue[] {
  if (field.type === 'upload') return validateUploadTarget(where, name, field, collectionMap)
  if (field.type === 'relationship') {
    return validateRelationshipTarget(where, name, field, collectionMap)
  }
  if (field.type === 'join') {
    return validateJoinTarget(
      where,
      name,
      field,
      currentCollectionSlug,
      collectionMap,
      localization,
    )
  }
  return []
}

function validateFieldTargets(
  where: string,
  fields: Record<string, Field>,
  collectionMap: Map<string, CollectionConfig>,
  currentCollectionSlug?: string,
  localization?: LocalizationConfig,
): ConfigIssue[] {
  return Object.entries(fields).flatMap(([name, field]) => [
    ...validateFieldTarget(where, name, field, collectionMap, currentCollectionSlug, localization),
    ...nestedFields(at(where, name), field).flatMap((nested) =>
      validateFieldTargets(
        nested.path,
        nested.fields,
        collectionMap,
        currentCollectionSlug,
        localization,
      ),
    ),
  ])
}

function resolveJoinOnField(fields: Record<string, Field>, on: string): Field | undefined {
  const flat = flattenFields(fields)
  if (!on.includes('.')) return flat[on]
  const parts = on.split('.')
  let current = flat
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part) return undefined
    const f = current[part]
    if (!f) return undefined
    if (i === parts.length - 1) return f
    if (f.type !== 'group') return undefined
    current = flattenFields(f.fields)
  }
  return undefined
}

function validateJoinTargetQuery(
  where: string,
  name: string,
  field: JoinField,
  targetCol: CollectionConfig,
  localization?: LocalizationConfig,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (typeof field.sort === 'string' && field.sort.trim()) {
    for (const problem of validateSort(field.sort, targetCol, localization)) {
      issues.push(
        issue(
          `${at(where, name)}.sort`,
          `join field "${name}" has invalid sort "${field.sort}": ${problem.message}`,
        ),
      )
    }
  }
  if (field.where && typeof field.where === 'object' && !Array.isArray(field.where)) {
    for (const problem of validateWhere(field.where, targetCol, localization)) {
      issues.push(
        issue(
          `${at(where, name)}.where`,
          `join field "${name}" has invalid where: ${problem.message}`,
        ),
      )
    }
  }
  return issues
}

function validateJoinRelationTarget(
  where: string,
  name: string,
  field: JoinField,
  currentCollectionSlug: string,
  targetCol: CollectionConfig,
): ConfigIssue[] {
  if (typeof field.on !== 'string' || !field.on.trim()) return []
  const targetField = resolveJoinOnField(targetCol.fields, field.on)
  if (!targetField) {
    return [
      issue(
        at(where, name),
        `join field "${name}" refers to unknown field "${field.on}" on collection "${field.collection}".`,
      ),
    ]
  }
  if (targetField.type !== 'relationship') {
    return [
      issue(
        at(where, name),
        `join field "${name}" field "${field.on}" on collection "${field.collection}" must be a relationship field, got "${targetField.type}".`,
      ),
    ]
  }
  const targets = Array.isArray(targetField.relationTo)
    ? targetField.relationTo
    : [targetField.relationTo]
  if (!targets.includes(currentCollectionSlug)) {
    return [
      issue(
        at(where, name),
        `join field "${name}" field "${field.on}" on collection "${field.collection}" does not relate to "${currentCollectionSlug}".`,
      ),
    ]
  }
  return []
}

function validateJoinTarget(
  where: string,
  name: string,
  field: JoinField,
  currentCollectionSlug: string | undefined,
  collectionMap: Map<string, CollectionConfig>,
  localization?: LocalizationConfig,
): ConfigIssue[] {
  if (!currentCollectionSlug) {
    return [
      issue(at(where, name), `join field "${name}" is only supported on collections, not globals.`),
    ]
  }
  if (typeof field.collection !== 'string' || !field.collection.trim()) return []
  const targetCol = collectionMap.get(field.collection)
  if (!targetCol) {
    return [
      issue(
        at(where, name),
        `join field "${name}" refers to unknown collection "${field.collection}".`,
      ),
    ]
  }
  const relationIssues = validateJoinRelationTarget(
    where,
    name,
    field,
    currentCollectionSlug,
    targetCol,
  )
  if (relationIssues.length > 0) return relationIssues
  return validateJoinTargetQuery(where, name, field, targetCol, localization)
}

function validateUploadTarget(
  where: string,
  name: string,
  field: UploadField,
  collectionMap: Map<string, CollectionConfig>,
): ConfigIssue[] {
  const target = collectionMap.get(field.relationTo)
  if (!target) {
    return [
      issue(
        at(where, name),
        `upload field "${name}" refers to unknown collection "${field.relationTo}".`,
      ),
    ]
  }
  if (!target.upload) {
    return [
      issue(
        at(where, name),
        `upload field "${name}" refers to collection "${field.relationTo}" which does not have upload enabled.`,
      ),
    ]
  }
  return []
}

function validatePolymorphicTargets(
  where: string,
  name: string,
  relationTo: readonly string[],
  collectionMap: Map<string, CollectionConfig>,
): ConfigIssue[] {
  if (relationTo.length === 0) {
    return [
      issue(
        at(where, name),
        `relationship field "${name}" must specify at least one collection in "relationTo".`,
      ),
    ]
  }
  const issues: ConfigIssue[] = []
  const seen = new Set<string>()
  for (const slug of relationTo) {
    if (seen.has(slug)) {
      issues.push(
        issue(
          at(where, name),
          `relationship field "${name}" has duplicate collection "${slug}" in "relationTo".`,
        ),
      )
      continue
    }
    seen.add(slug)
    if (!collectionMap.has(slug)) {
      issues.push(
        issue(
          at(where, name),
          `relationship field "${name}" refers to unknown collection "${slug}".`,
        ),
      )
    }
  }
  return issues
}

function validateRelationshipTarget(
  where: string,
  name: string,
  field: RelationshipField,
  collectionMap: Map<string, CollectionConfig>,
): ConfigIssue[] {
  if (Array.isArray(field.relationTo)) {
    return validatePolymorphicTargets(where, name, field.relationTo, collectionMap)
  }
  const slug = field.relationTo as string
  if (!collectionMap.has(slug)) {
    return [
      issue(
        at(where, name),
        `relationship field "${name}" refers to unknown collection "${slug}".`,
      ),
    ]
  }
  return []
}

function validateCollection(
  collection: CollectionConfig,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
): ConfigIssue[] {
  const where = at('collections', collection.slug)
  const isUpload = Boolean(collection.upload)
  const hasVersions = Boolean(collection.versions)
  return [
    ...validateSlug(collection.slug, 'Collection'),
    ...validateFields(
      `${where}.fields`,
      collection.fields,
      isUpload,
      1,
      hasVersions,
      dbAdapter,
      hasLocalization,
    ),
    ...validatePagination(where, collection.pagination),
    ...validateVersions(where, collection.versions),
    ...validateAdmin(where, collection),
    ...validateAccess(where, collection),
    ...validateScopedWebhooks(where, collection.webhooks),
  ]
}

function validateAutosave(where: string, autosave: unknown): ConfigIssue[] {
  if (autosave === undefined) return []
  if (typeof autosave === 'boolean') return []
  if (typeof autosave !== 'object' || autosave === null || Array.isArray(autosave)) {
    return [issue(`${where}.autosave`, `autosave must be a boolean or an object.`)]
  }
  const obj = autosave as Record<string, unknown>
  if (obj.interval !== undefined) {
    if (typeof obj.interval !== 'number' || !Number.isInteger(obj.interval) || obj.interval < 500) {
      return [
        issue(
          `${where}.autosave.interval`,
          `autosave.interval must be an integer of at least 500ms.`,
        ),
      ]
    }
  }
  return []
}

function validateDrafts(where: string, drafts: unknown): ConfigIssue[] {
  if (drafts === undefined) return []
  if (typeof drafts === 'boolean') return []
  if (typeof drafts === 'object' && drafts !== null && !Array.isArray(drafts)) {
    const d = drafts as Record<string, unknown>
    return validateAutosave(`${where}.versions.drafts`, d.autosave)
  }
  return [issue(`${where}.versions.drafts`, `versions.drafts must be a boolean or an object.`)]
}

function validateMaxPerDoc(where: string, maxPerDoc: unknown): ConfigIssue[] {
  if (maxPerDoc === undefined) return []
  if (typeof maxPerDoc !== 'number' || !Number.isInteger(maxPerDoc) || maxPerDoc < 0) {
    return [
      issue(`${where}.versions.maxPerDoc`, `versions.maxPerDoc must be a non-negative integer.`),
    ]
  }
  return []
}

function validateVersions(where: string, versions?: unknown): ConfigIssue[] {
  if (versions === undefined || versions === null) return []
  if (typeof versions !== 'object' || Array.isArray(versions)) {
    return [issue(`${where}.versions`, `\`versions\` must be an object.`)]
  }
  const v = versions as Record<string, unknown>
  const draftsEnabled = Boolean(
    v.drafts === true || (typeof v.drafts === 'object' && v.drafts !== null),
  )

  const issues = [
    ...validateDrafts(where, v.drafts),
    ...validateAutosave(`${where}.versions`, v.autosave),
    ...validateMaxPerDoc(where, v.maxPerDoc),
  ]

  if (v.autosave !== undefined && !draftsEnabled) {
    issues.push(
      issue(`${where}.versions.autosave`, `versions.autosave requires drafts to be enabled.`),
    )
  }

  return issues
}

function validatePaginationBound(
  where: string,
  key: 'defaultLimit' | 'maxLimit',
  value: number | undefined,
): ConfigIssue[] {
  if (value === undefined) return []
  if (!Number.isInteger(value) || value <= 0) {
    return [
      issue(under(where, `pagination.${key}`), `pagination.${key} must be a positive integer.`),
    ]
  }
  return []
}

function validatePagination(
  where: string,
  pagination: PaginationConfig | undefined,
): ConfigIssue[] {
  if (!pagination) return []
  const issues = [
    ...validatePaginationBound(where, 'defaultLimit', pagination.defaultLimit),
    ...validatePaginationBound(where, 'maxLimit', pagination.maxLimit),
  ]
  const { defaultLimit, maxLimit } = pagination
  if (defaultLimit !== undefined && maxLimit !== undefined && defaultLimit > maxLimit) {
    issues.push(
      issue(
        under(where, `pagination.defaultLimit`),
        `pagination.defaultLimit (${defaultLimit}) cannot be greater than pagination.maxLimit (${maxLimit}).`,
      ),
    )
  }
  return issues
}

function validateGlobal(
  global: GlobalConfig,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
): ConfigIssue[] {
  const where = at('globals', global.slug)
  const hasVersions = Boolean(global.versions)
  return [
    ...validateSlug(global.slug, 'Global'),
    ...validateFields(
      `${where}.fields`,
      global.fields,
      false,
      1,
      hasVersions,
      dbAdapter,
      hasLocalization,
    ),
    ...validateVersions(where, global.versions),
    ...validatePreview(where, global.admin?.preview),
    ...validateActions(where, global.admin?.actions, global.endpoints, true),
    ...validateGlobalAccess(where, global),
    ...validateScopedWebhooks(where, global.webhooks),
  ]
}

function validateFieldLocalization(
  where: string,
  name: string,
  field: Field,
  hasLocalization: boolean,
  containerLocalized: boolean,
): ConfigIssue[] {
  if (field.type === 'tabs' || field.type === 'row' || field.type === 'collapsible') {
    if ((field as unknown as { localized?: boolean }).localized) {
      return [
        issue(
          at(where, name),
          `layout field "${name}" (${field.type}) cannot be localized. Set localized on its child fields instead.`,
        ),
      ]
    }
    return []
  }
  if (field.type === 'join') {
    if ((field as unknown as { localized?: boolean }).localized) {
      return [
        issue(
          at(where, name),
          `join field "${name}" cannot be localized because it holds no stored data.`,
        ),
      ]
    }
    return []
  }
  if (!field.localized) return []
  if (!hasLocalization) {
    return [
      issue(
        at(where, name),
        `field "${name}" has localized: true, but localization is not configured in defineConfig({ localization: ... }).`,
      ),
    ]
  }
  if (containerLocalized) {
    return [
      issue(
        at(where, name),
        `field "${name}" cannot be localized because its parent container is already localized.`,
      ),
    ]
  }
  return []
}

interface ScopeFieldItem {
  name: string
  /** Config path, for the issue. */
  at: string
  /** Where it was declared, for the message. */
  path: string
  isLayout: boolean
}

function collectScopeFields(
  where: string,
  fields: Record<string, Field>,
  currentPath: string,
  collected: ScopeFieldItem[],
): void {
  for (const [name, field] of Object.entries(fields)) {
    const fieldPath = currentPath ? `${currentPath} -> field "${name}"` : `field "${name}"`
    const itemPath = at(where, name)
    if (field.type === 'tabs') {
      collected.push({ name, at: itemPath, path: fieldPath, isLayout: true })
      for (const [index, tab] of (field.tabs ?? []).entries()) {
        const tabPath = atItem(`${itemPath}.tabs`, tab.label, index)
        collectScopeFields(
          `${tabPath}.fields`,
          tab.fields ?? {},
          `${fieldPath} -> tab "${tab.label}"`,
          collected,
        )
      }
    } else if (field.type === 'row' || field.type === 'collapsible') {
      collected.push({ name, at: itemPath, path: fieldPath, isLayout: true })
      collectScopeFields(`${itemPath}.fields`, field.fields ?? {}, fieldPath, collected)
    } else {
      collected.push({ name, at: itemPath, path: fieldPath, isLayout: false })
    }
  }
}

function validateScopeFieldCollisions(where: string, fields: Record<string, Field>): ConfigIssue[] {
  const collected: ScopeFieldItem[] = []
  collectScopeFields(where, fields, '', collected)

  const issues: ConfigIssue[] = []
  const dataFieldMap = new Map<string, string>()
  const layoutFieldMap = new Map<string, string>()

  for (const item of collected) {
    if (item.isLayout) {
      if (layoutFieldMap.has(item.name)) {
        const prevPath = layoutFieldMap.get(item.name)!
        issues.push(
          issue(
            item.at,
            `duplicate layout field key "${item.name}" in the same scope (declared in ${prevPath} and ${item.path}).`,
          ),
        )
      } else {
        layoutFieldMap.set(item.name, item.path)
      }
    } else {
      if (dataFieldMap.has(item.name)) {
        const prevPath = dataFieldMap.get(item.name)!
        issues.push(
          issue(
            item.at,
            `duplicate field name "${item.name}" in the same scope (declared in ${prevPath} and ${item.path}).`,
          ),
        )
      } else {
        dataFieldMap.set(item.name, item.path)
      }
    }
  }

  for (const [name, path] of dataFieldMap) {
    if (layoutFieldMap.has(name)) {
      const layoutPath = layoutFieldMap.get(name)!
      issues.push(
        issue(
          at(where, name),
          `field name "${name}" (${path}) collides with layout container "${layoutPath}".`,
        ),
      )
    }
  }

  return issues
}

interface FieldsValidationContext {
  isUpload: boolean
  depth: number
  hasVersions: boolean
  dbAdapter?: DatabaseAdapter
  hasLocalization: boolean
  containerLocalized: boolean
  layoutDepth: number
  scopeFields?: Record<string, Field>
}

function validateFieldEntry(
  where: string,
  name: string,
  field: Field,
  fields: Record<string, Field>,
  ctx: FieldsValidationContext,
): ConfigIssue[] {
  const isRoot = ctx.depth === 1 && ctx.layoutDepth === 0
  const issues = [
    ...validateFieldName(where, name, isRoot && ctx.isUpload, isRoot && ctx.hasVersions),
  ]
  if ((ctx.depth > 1 || ctx.layoutDepth > 0) && name === 'id') {
    issues.push(issue(at(where, name), `field name "id" is reserved.`))
  }
  issues.push(
    ...validateFieldLocalization(where, name, field, ctx.hasLocalization, ctx.containerLocalized),
    ...validateField(
      where,
      name,
      field,
      ctx.scopeFields ?? fields,
      ctx.depth,
      ctx.dbAdapter,
      ctx.hasLocalization,
      ctx.containerLocalized,
      ctx.layoutDepth,
    ),
  )
  return issues
}

function validateFields(
  where: string,
  fields: Record<string, Field>,
  isUpload: boolean,
  depth: number,
  hasVersions = false,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
  scopeFields?: Record<string, Field>,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (layoutDepth === 0) {
    issues.push(...validateScopeFieldCollisions(where, fields))
  }
  const resolvedScopeFields = scopeFields ?? flattenFields(fields)
  const ctx: FieldsValidationContext = {
    isUpload,
    depth,
    hasVersions,
    dbAdapter,
    hasLocalization,
    containerLocalized,
    layoutDepth,
    scopeFields: resolvedScopeFields,
  }
  for (const [name, field] of Object.entries(fields)) {
    issues.push(...validateFieldEntry(where, name, field, fields, ctx))
  }
  return issues
}

function validateGroupField(where: string, name: string, depth: number): ConfigIssue[] {
  if (depth > 3) {
    return [issue(at(where, name), `group field "${name}" exceeds maximum nesting depth of 3.`)]
  }
  return []
}

function validateMinRows(where: string, name: string, minRows?: number): ConfigIssue[] {
  if (minRows !== undefined && (!Number.isInteger(minRows) || minRows < 0)) {
    return [
      issue(
        `${at(where, name)}.minRows`,
        `array field "${name}" minRows must be a non-negative integer.`,
      ),
    ]
  }
  return []
}

function validateMaxRows(where: string, name: string, maxRows?: number): ConfigIssue[] {
  if (maxRows === undefined) return []
  if (!Number.isInteger(maxRows) || maxRows <= 0) {
    return [
      issue(
        `${at(where, name)}.maxRows`,
        `array field "${name}" maxRows must be a positive integer.`,
      ),
    ]
  }
  if (maxRows > 500) {
    return [
      issue(
        `${at(where, name)}.maxRows`,
        `array field "${name}" maxRows (${maxRows}) exceeds maximum of 500.`,
      ),
    ]
  }
  return []
}

function validateArrayBounds(where: string, name: string, field: ArrayField): ConfigIssue[] {
  const issues = [
    ...validateMinRows(where, name, field.minRows),
    ...validateMaxRows(where, name, field.maxRows),
  ]
  if (field.minRows !== undefined && field.maxRows !== undefined && field.minRows > field.maxRows) {
    issues.push(
      issue(
        `${at(where, name)}.minRows`,
        `array field "${name}" minRows (${field.minRows}) cannot be greater than maxRows (${field.maxRows}).`,
      ),
    )
  }
  return issues
}

function validateArrayField(
  where: string,
  name: string,
  field: ArrayField,
  depth: number,
): ConfigIssue[] {
  const issues = validateArrayBounds(where, name, field)
  if (depth > 3) {
    issues.push(issue(at(where, name), `array field "${name}" exceeds maximum nesting depth of 3.`))
  }
  if (field.admin?.rowLabel && !field.fields[field.admin.rowLabel]) {
    issues.push(
      issue(
        `${at(where, name)}.admin.rowLabel`,
        `array field "${name}" admin.rowLabel refers to unknown field "${field.admin.rowLabel}".`,
      ),
    )
  }
  return issues
}

function validateBlocksBounds(where: string, name: string, field: BlocksField): ConfigIssue[] {
  const issues = [
    ...validateMinRows(where, name, field.minRows),
    ...validateMaxRows(where, name, field.maxRows),
  ]
  if (field.minRows !== undefined && field.maxRows !== undefined && field.minRows > field.maxRows) {
    issues.push(
      issue(
        `${at(where, name)}.minRows`,
        `blocks field "${name}" minRows (${field.minRows}) cannot be greater than maxRows (${field.maxRows}).`,
      ),
    )
  }
  return issues
}

function validateBlockSlugs(where: string, name: string, blocks: readonly Block[]): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  const seen = new Set<string>()
  for (const block of blocks) {
    if (!block.slug || typeof block.slug !== 'string') {
      issues.push(
        issue(at(where, name), `blocks field "${name}" contains a block with an invalid slug.`),
      )
      continue
    }
    if (seen.has(block.slug)) {
      issues.push(
        issue(at(where, name), `blocks field "${name}" has duplicate block slug "${block.slug}".`),
      )
    }
    seen.add(block.slug)
  }
  return issues
}

function validateBlocksField(
  where: string,
  name: string,
  field: BlocksField,
  depth: number,
): ConfigIssue[] {
  const issues = validateBlocksBounds(where, name, field)
  if (depth > 3) {
    issues.push(
      issue(at(where, name), `blocks field "${name}" exceeds maximum nesting depth of 3.`),
    )
  }
  if (!field.blocks || field.blocks.length === 0) {
    issues.push(issue(at(where, name), `blocks field "${name}" must define at least one block.`))
  } else {
    issues.push(...validateBlockSlugs(where, name, field.blocks))
  }
  return issues
}

function validateBlocksContent(
  where: string,
  name: string,
  field: BlocksField,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (!field.blocks) return issues
  for (const [index, block] of field.blocks.entries()) {
    const blockFields = `${atItem(`${at(where, name)}.blocks`, block.slug, index)}.fields`
    if ('id' in block.fields) {
      issues.push(issue(at(blockFields, 'id'), `field name "id" is reserved.`))
    }
    if ('blockType' in block.fields) {
      issues.push(issue(at(blockFields, 'blockType'), `field name "blockType" is reserved.`))
    }
    issues.push(
      ...validateFields(
        blockFields,
        block.fields,
        false,
        depth + 1,
        false,
        dbAdapter,
        hasLocalization,
        containerLocalized,
      ),
    )
  }
  return issues
}

const FIELD_ACCESS_OPS = ['read', 'create', 'update'] as const
type FieldAccessOp = (typeof FIELD_ACCESS_OPS)[number]

function validateFieldAccessKeys(
  where: string,
  name: string,
  access: Record<string, unknown>,
  isJoin = false,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  for (const key of Object.keys(access)) {
    if (isJoin && key !== 'read') {
      issues.push(
        issue(
          `${at(where, name)}.access`,
          `join field "${name}" access does not support "${key}". Only "read" is supported.`,
        ),
      )
      continue
    }
    if (!FIELD_ACCESS_OPS.includes(key as FieldAccessOp)) {
      issues.push(
        issue(
          `${at(where, name)}.access`,
          `field "${name}" access does not support "${key}". Only "read", "create", and "update" are supported.`,
        ),
      )
    }
  }
  return issues
}

function validateFieldAccessOps(
  where: string,
  name: string,
  access: Record<string, unknown>,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  for (const op of FIELD_ACCESS_OPS) {
    const fn = access[op]
    if (fn !== undefined && typeof fn !== 'function') {
      issues.push(
        issue(`${at(where, name)}.access`, `field "${name}" access.${op} must be a function.`),
      )
    }
  }
  return issues
}

function validateFieldAccess(where: string, name: string, field: Field): ConfigIssue[] {
  const access = (field as unknown as { access?: unknown }).access
  if (access === undefined) return []
  if (field.type === 'tabs' || field.type === 'row' || field.type === 'collapsible') {
    return [
      issue(
        at(where, name),
        `layout field "${name}" (${field.type}) cannot declare access control. Set access on its child fields instead.`,
      ),
    ]
  }
  if (typeof access !== 'object' || access === null) {
    return [issue(`${at(where, name)}.access`, `field "${name}" access must be an object.`)]
  }
  const obj = access as Record<string, unknown>
  return [
    ...validateFieldAccessKeys(where, name, obj, field.type === 'join'),
    ...validateFieldAccessOps(where, name, obj),
  ]
}

function validateContainerField(
  where: string,
  name: string,
  field: GroupField | ArrayField | BlocksField,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
): ConfigIssue[] {
  if (field.type === 'group') {
    return [
      ...validateGroupField(where, name, depth),
      ...validateFields(
        `${at(where, name)}.fields`,
        field.fields,
        false,
        depth + 1,
        false,
        dbAdapter,
        hasLocalization,
        containerLocalized,
      ),
    ]
  }
  if (field.type === 'array') {
    return [
      ...validateArrayField(where, name, field, depth),
      ...validateFields(
        `${at(where, name)}.fields`,
        field.fields,
        false,
        depth + 1,
        false,
        dbAdapter,
        hasLocalization,
        containerLocalized || Boolean(field.localized),
      ),
    ]
  }
  return [
    ...validateBlocksField(where, name, field, depth),
    ...validateBlocksContent(
      where,
      name,
      field,
      depth,
      dbAdapter,
      hasLocalization,
      containerLocalized || Boolean(field.localized),
    ),
  ]
}

function validateTextLikeField(
  where: string,
  name: string,
  field: Field,
  fields: Record<string, Field>,
  dbAdapter?: DatabaseAdapter,
): ConfigIssue[] | null {
  switch (field.type) {
    case 'text':
      return validateTextField(where, name, field, dbAdapter)
    case 'textarea':
      return validateTextareaField(where, name, field)
    case 'code':
      return validateCodeField(where, name, field)
    case 'slug':
      return validateSlugField(where, name, field, fields)
    default:
      return null
  }
}

function validateScalarField(where: string, name: string, field: Field): ConfigIssue[] | null {
  switch (field.type) {
    case 'number':
      return validateNumberField(where, name, field)
    case 'json':
      return validateJsonField(where, name, field)
    case 'radio':
      return validateRadioField(where, name, field)
    case 'point':
      return validatePointField(where, name, field)
    default:
      return null
  }
}

function validateLayoutDepth(
  where: string,
  name: string,
  type: string,
  layoutDepth: number,
): ConfigIssue[] {
  if (layoutDepth >= 3) {
    return [
      issue(
        at(where, name),
        `layout field "${name}" (${type}) exceeds maximum layout nesting depth of 3.`,
      ),
    ]
  }
  return []
}

function validateTabLabel(
  where: string,
  tabsName: string,
  label: string,
  index: number,
): ConfigIssue[] {
  if (!label) {
    return [
      issue(
        `${where}.label`,
        `tab ${index} in tabs field "${tabsName}" must have a non-empty string "label".`,
      ),
    ]
  }
  return []
}

function validateTabAdmin(where: string, tab: Tab, label: string): ConfigIssue[] {
  if (
    tab.admin?.condition !== undefined &&
    (typeof tab.admin.condition !== 'object' ||
      tab.admin.condition === null ||
      Array.isArray(tab.admin.condition))
  ) {
    return [issue(`${where}.admin.condition`, `tab "${label}" admin.condition must be an object.`)]
  }
  return []
}

function validateSingleTab(
  where: string,
  tabsName: string,
  rawTab: unknown,
  index: number,
  ctx: FieldsValidationContext,
): ConfigIssue[] {
  const tabsPath = `${at(where, tabsName)}.tabs`
  if (!rawTab || typeof rawTab !== 'object') {
    return [issue(at(tabsPath, index), `each tab in tabs field "${tabsName}" must be an object.`)]
  }
  const tab = rawTab as Tab
  const label = typeof tab.label === 'string' && tab.label.trim() ? tab.label : ''
  const tabPath = atItem(tabsPath, label, index)
  const issues = validateTabLabel(tabPath, tabsName, label, index)
  if (!tab.fields || typeof tab.fields !== 'object') {
    issues.push(
      issue(`${tabPath}.fields`, `tab "${label || 'unnamed'}" must have a fields object.`),
    )
    return issues
  }
  issues.push(...validateTabAdmin(tabPath, tab, label))
  issues.push(
    ...validateFields(
      `${tabPath}.fields`,
      tab.fields,
      false,
      ctx.depth,
      false,
      ctx.dbAdapter,
      ctx.hasLocalization,
      ctx.containerLocalized,
      ctx.layoutDepth + 1,
      ctx.scopeFields,
    ),
  )
  return issues
}

function validateTabsField(
  where: string,
  name: string,
  field: TabsField,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
  scopeFields?: Record<string, Field>,
): ConfigIssue[] {
  if (!Array.isArray(field.tabs) || field.tabs.length === 0) {
    return [issue(at(where, name), `tabs field "${name}" must define at least one tab.`)]
  }
  const issues: ConfigIssue[] = []
  const ctx: FieldsValidationContext = {
    isUpload: false,
    depth,
    hasVersions: false,
    dbAdapter,
    hasLocalization,
    containerLocalized,
    layoutDepth,
    scopeFields,
  }
  field.tabs.forEach((tab, index) => {
    issues.push(...validateSingleTab(where, name, tab, index, ctx))
  })
  return issues
}

function validateRowField(
  where: string,
  name: string,
  field: RowField,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
  scopeFields?: Record<string, Field>,
): ConfigIssue[] {
  if (!field.fields || typeof field.fields !== 'object') {
    return [issue(at(where, name), `row field "${name}" must have a fields object.`)]
  }
  return validateFields(
    `${at(where, name)}.fields`,
    field.fields,
    false,
    depth,
    false,
    dbAdapter,
    hasLocalization,
    containerLocalized,
    layoutDepth + 1,
    scopeFields,
  )
}

function validateCollapsibleField(
  where: string,
  name: string,
  field: CollapsibleField,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
  scopeFields?: Record<string, Field>,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (typeof field.label !== 'string' || !field.label.trim()) {
    issues.push(
      issue(at(where, name), `collapsible field "${name}" must have a non-empty string label.`),
    )
  }
  if (!field.fields || typeof field.fields !== 'object') {
    issues.push(issue(at(where, name), `collapsible field "${name}" must have a fields object.`))
    return issues
  }
  if (field.initiallyCollapsed !== undefined && typeof field.initiallyCollapsed !== 'boolean') {
    issues.push(
      issue(
        `${at(where, name)}.initiallyCollapsed`,
        `collapsible field "${name}" initiallyCollapsed must be a boolean.`,
      ),
    )
  }
  issues.push(
    ...validateFields(
      `${at(where, name)}.fields`,
      field.fields,
      false,
      depth,
      false,
      dbAdapter,
      hasLocalization,
      containerLocalized,
      layoutDepth + 1,
      scopeFields,
    ),
  )
  return issues
}

function validateLayoutField(
  where: string,
  name: string,
  field: TabsField | RowField | CollapsibleField,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
  scopeFields?: Record<string, Field>,
): ConfigIssue[] {
  const depthIssues = validateLayoutDepth(where, name, field.type, layoutDepth)
  if (depthIssues.length > 0) return depthIssues

  switch (field.type) {
    case 'tabs':
      return validateTabsField(
        where,
        name,
        field,
        depth,
        dbAdapter,
        hasLocalization,
        containerLocalized,
        layoutDepth,
        scopeFields,
      )
    case 'row':
      return validateRowField(
        where,
        name,
        field,
        depth,
        dbAdapter,
        hasLocalization,
        containerLocalized,
        layoutDepth,
        scopeFields,
      )
    case 'collapsible':
      return validateCollapsibleField(
        where,
        name,
        field,
        depth,
        dbAdapter,
        hasLocalization,
        containerLocalized,
        layoutDepth,
        scopeFields,
      )
  }
}

function validateNonScalarFieldType(
  where: string,
  name: string,
  field: Field,
  fields: Record<string, Field>,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
): ConfigIssue[] {
  if (isLayoutField(field)) {
    return validateLayoutField(
      where,
      name,
      field,
      depth,
      dbAdapter,
      hasLocalization,
      containerLocalized,
      layoutDepth,
      fields,
    )
  }
  if (field.type === 'group' || field.type === 'array' || field.type === 'blocks') {
    return validateContainerField(
      where,
      name,
      field,
      depth,
      dbAdapter,
      hasLocalization,
      containerLocalized,
    )
  }
  if (field.type === 'join') {
    return validateJoinField(where, name, field, depth)
  }
  return []
}

function validateFieldType(
  where: string,
  name: string,
  field: Field,
  fields: Record<string, Field>,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
): ConfigIssue[] {
  const textLike = validateTextLikeField(where, name, field, fields, dbAdapter)
  if (textLike) return textLike

  const scalar = validateScalarField(where, name, field)
  if (scalar) return scalar

  return validateNonScalarFieldType(
    where,
    name,
    field,
    fields,
    depth,
    dbAdapter,
    hasLocalization,
    containerLocalized,
    layoutDepth,
  )
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

function validateJoinFieldOptions(where: string, name: string, field: JoinField): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (
    field.limit !== undefined &&
    (!Number.isInteger(field.limit) || field.limit <= 0 || field.limit > 100)
  ) {
    issues.push(
      issue(
        `${at(where, name)}.limit`,
        `join field "${name}" limit must be a positive integer up to 100.`,
      ),
    )
  }
  if (field.sort !== undefined && !isNonEmptyString(field.sort)) {
    issues.push(
      issue(`${at(where, name)}.sort`, `join field "${name}" sort must be a non-empty string.`),
    )
  }
  if (field.where !== undefined && !isPlainRecord(field.where)) {
    issues.push(issue(`${at(where, name)}.where`, `join field "${name}" where must be an object.`))
  }
  return issues
}

function validateJoinField(
  where: string,
  name: string,
  field: JoinField,
  depth: number,
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (depth > 1) {
    issues.push(
      issue(
        at(where, name),
        `join field "${name}" cannot be nested inside group, array, or blocks fields.`,
      ),
    )
  }
  if ((field as unknown as { required?: boolean }).required) {
    issues.push(
      issue(at(where, name), `join field "${name}" cannot be required because it is read-only.`),
    )
  }
  if (!isNonEmptyString(field.collection)) {
    issues.push(
      issue(at(where, name), `join field "${name}" must specify a non-empty "collection" slug.`),
    )
  }
  if (!isNonEmptyString(field.on)) {
    issues.push(
      issue(at(where, name), `join field "${name}" must specify a non-empty "on" field name.`),
    )
  }
  return [...issues, ...validateJoinFieldOptions(where, name, field)]
}

const CONTAINER_FIELD_TYPES = new Set(['group', 'array', 'blocks', 'tabs', 'row', 'collapsible'])

function validateFieldComponent(where: string, name: string, field: Field): ConfigIssue[] {
  const component: unknown = field.admin?.component
  if (component === undefined) return []
  if (typeof component !== 'string' || component.trim() === '') {
    return [
      issue(
        `${at(where, name)}.admin.component`,
        `field "${name}" admin.component must be a non-empty string.`,
      ),
    ]
  }
  if (CONTAINER_FIELD_TYPES.has(field.type)) {
    return [
      issue(
        at(where, name),
        `${field.type} field "${name}" cannot set admin.component. It renders its nested fields; set the component on one of them instead.`,
      ),
    ]
  }
  return []
}

function validateField(
  where: string,
  name: string,
  field: Field,
  fields: Record<string, Field>,
  depth: number,
  dbAdapter?: DatabaseAdapter,
  hasLocalization = false,
  containerLocalized = false,
  layoutDepth = 0,
): ConfigIssue[] {
  return [
    ...validateFieldAccess(where, name, field),
    ...validateFieldComponent(where, name, field),
    ...validateFieldType(
      where,
      name,
      field,
      fields,
      depth,
      dbAdapter,
      hasLocalization,
      containerLocalized,
      layoutDepth,
    ),
  ]
}

function validateSlugField(
  where: string,
  name: string,
  field: SlugField,
  fields: Record<string, Field>,
): ConfigIssue[] {
  if (field.from === undefined) return []
  if (field.from === name) {
    return [issue(at(where, name), `slug field "${name}" cannot refer to itself in \`from\`.`)]
  }
  const sourceField = fields[field.from]
  if (!sourceField) {
    return [
      issue(
        at(where, name),
        `slug field "${name}" \`from\` refers to unknown field "${field.from}".`,
      ),
    ]
  }
  if (!TEXT_LIKE_FIELD_TYPES.has(sourceField.type)) {
    return [
      issue(
        at(where, name),
        `slug field "${name}" \`from\` must refer to a text-like field, but "${field.from}" is of type "${sourceField.type}".`,
      ),
    ]
  }
  return []
}

function validateTextMaxLength(
  where: string,
  name: string,
  maxLength: number | undefined,
  dbAdapter?: DatabaseAdapter,
): ConfigIssue[] {
  if (maxLength === undefined) return []
  if (!Number.isInteger(maxLength) || maxLength <= 0) {
    return [
      issue(
        `${at(where, name)}.maxLength`,
        `text field "${name}" maxLength must be a positive integer.`,
      ),
    ]
  }
  if (dbAdapter?.maxStringLength !== undefined && maxLength > dbAdapter.maxStringLength) {
    const dbLabel = dbAdapter.name === 'mysql' ? 'MySQL' : dbAdapter.name
    return [
      issue(
        `${at(where, name)}.maxLength`,
        `text field "${name}" maxLength (${maxLength}) exceeds ${dbLabel} VARCHAR limit of ${dbAdapter.maxStringLength}. Use a textarea field for longer text.`,
      ),
    ]
  }
  return []
}

function validateTextMinLength(
  where: string,
  name: string,
  minLength: number | undefined,
  maxLength: number | undefined,
): ConfigIssue[] {
  if (minLength === undefined) return []
  if (!Number.isInteger(minLength) || minLength < 0) {
    return [
      issue(
        `${at(where, name)}.minLength`,
        `text field "${name}" minLength must be a non-negative integer.`,
      ),
    ]
  }
  if (maxLength !== undefined && minLength > maxLength) {
    return [
      issue(
        `${at(where, name)}.minLength`,
        `text field "${name}" minLength (${minLength}) cannot be greater than maxLength (${maxLength}).`,
      ),
    ]
  }
  return []
}

function validateScalarMinRows(
  where: string,
  name: string,
  fieldType: string,
  minRows?: number,
): ConfigIssue[] {
  if (minRows !== undefined && (!Number.isInteger(minRows) || minRows < 0)) {
    return [
      issue(
        `${at(where, name)}.minRows`,
        `${fieldType} field "${name}" minRows must be a non-negative integer.`,
      ),
    ]
  }
  return []
}

function validateScalarMaxRows(
  where: string,
  name: string,
  fieldType: string,
  maxRows?: number,
): ConfigIssue[] {
  if (maxRows === undefined) return []
  if (!Number.isInteger(maxRows) || maxRows <= 0) {
    return [
      issue(
        `${at(where, name)}.maxRows`,
        `${fieldType} field "${name}" maxRows must be a positive integer.`,
      ),
    ]
  }
  if (maxRows > 500) {
    return [
      issue(
        `${at(where, name)}.maxRows`,
        `${fieldType} field "${name}" maxRows (${maxRows}) exceeds maximum of 500.`,
      ),
    ]
  }
  return []
}

function validateScalarRows(
  where: string,
  name: string,
  fieldType: string,
  minRows?: number,
  maxRows?: number,
): ConfigIssue[] {
  const issues = [
    ...validateScalarMinRows(where, name, fieldType, minRows),
    ...validateScalarMaxRows(where, name, fieldType, maxRows),
  ]
  if (minRows !== undefined && maxRows !== undefined && minRows > maxRows) {
    issues.push(
      issue(
        `${at(where, name)}.minRows`,
        `${fieldType} field "${name}" minRows (${minRows}) cannot be greater than maxRows (${maxRows}).`,
      ),
    )
  }
  return issues
}

function validateHasManyRowOptions(
  where: string,
  name: string,
  fieldType: string,
  hasMany?: boolean,
  minRows?: number,
  maxRows?: number,
): ConfigIssue[] {
  if (!hasMany) {
    if (minRows !== undefined || maxRows !== undefined) {
      return [
        issue(
          at(where, name),
          `${fieldType} field "${name}" cannot set minRows or maxRows unless hasMany is true.`,
        ),
      ]
    }
    return []
  }
  return validateScalarRows(where, name, fieldType, minRows, maxRows)
}

function validateTextDefaultValue(where: string, name: string, field: TextField): ConfigIssue[] {
  if (field.defaultValue === undefined) return []
  if (field.hasMany) {
    if (!Array.isArray(field.defaultValue)) {
      return [
        issue(
          `${at(where, name)}.defaultValue`,
          `text field "${name}" defaultValue must be an array when hasMany is true.`,
        ),
      ]
    }
    if (field.defaultValue.some((v) => typeof v !== 'string')) {
      return [
        issue(
          `${at(where, name)}.defaultValue`,
          `text field "${name}" defaultValue must only contain strings.`,
        ),
      ]
    }
    return []
  }
  if (Array.isArray(field.defaultValue)) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `text field "${name}" defaultValue cannot be an array when hasMany is not true.`,
      ),
    ]
  }
  if (typeof field.defaultValue !== 'string') {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `text field "${name}" defaultValue must be a string.`,
      ),
    ]
  }
  return []
}

function validateNumberArrayDefaultValue(
  where: string,
  name: string,
  field: NumberField,
): ConfigIssue[] {
  if (!Array.isArray(field.defaultValue)) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `number field "${name}" defaultValue must be an array when hasMany is true.`,
      ),
    ]
  }
  if (field.defaultValue.some((v) => typeof v !== 'number' || Number.isNaN(v))) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `number field "${name}" defaultValue must only contain numbers.`,
      ),
    ]
  }
  if (field.integer && field.defaultValue.some((v) => !Number.isInteger(v))) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `number field "${name}" defaultValue items must be integers when integer is true.`,
      ),
    ]
  }
  return []
}

function validateNumberScalarDefaultValue(
  where: string,
  name: string,
  field: NumberField,
): ConfigIssue[] {
  if (Array.isArray(field.defaultValue)) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `number field "${name}" defaultValue cannot be an array when hasMany is not true.`,
      ),
    ]
  }
  if (typeof field.defaultValue !== 'number' || Number.isNaN(field.defaultValue)) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `number field "${name}" defaultValue must be a number.`,
      ),
    ]
  }
  if (field.integer && !Number.isInteger(field.defaultValue)) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `number field "${name}" defaultValue must be an integer when integer is true.`,
      ),
    ]
  }
  return []
}

function validateNumberDefaultValue(
  where: string,
  name: string,
  field: NumberField,
): ConfigIssue[] {
  if (field.defaultValue === undefined) return []
  return field.hasMany
    ? validateNumberArrayDefaultValue(where, name, field)
    : validateNumberScalarDefaultValue(where, name, field)
}

function validateNumberBounds(where: string, name: string, field: NumberField): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (field.min !== undefined && (typeof field.min !== 'number' || Number.isNaN(field.min))) {
    issues.push(
      issue(`${at(where, name)}.min`, `number field "${name}" min must be a valid number.`),
    )
  }
  if (field.max !== undefined && (typeof field.max !== 'number' || Number.isNaN(field.max))) {
    issues.push(
      issue(`${at(where, name)}.max`, `number field "${name}" max must be a valid number.`),
    )
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
    issues.push(
      issue(
        `${at(where, name)}.min`,
        `number field "${name}" min (${field.min}) cannot be greater than max (${field.max}).`,
      ),
    )
  }
  return issues
}

function validateNumberField(where: string, name: string, field: NumberField): ConfigIssue[] {
  return [
    ...validateNumberBounds(where, name, field),
    ...validateHasManyRowOptions(
      where,
      name,
      'number',
      field.hasMany,
      field.minRows,
      field.maxRows,
    ),
    ...validateNumberDefaultValue(where, name, field),
  ]
}

function validateTextField(
  where: string,
  name: string,
  field: TextField,
  dbAdapter?: DatabaseAdapter,
): ConfigIssue[] {
  return [
    ...(field.hasMany ? [] : validateTextMaxLength(where, name, field.maxLength, dbAdapter)),
    ...validateTextMinLength(where, name, field.minLength, field.maxLength),
    ...validateHasManyRowOptions(where, name, 'text', field.hasMany, field.minRows, field.maxRows),
    ...validateTextDefaultValue(where, name, field),
  ]
}

function validateTextareaField(where: string, name: string, field: TextareaField): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (field.maxLength !== undefined) {
    if (!Number.isInteger(field.maxLength) || field.maxLength <= 0) {
      issues.push(
        issue(
          `${at(where, name)}.maxLength`,
          `textarea field "${name}" maxLength must be a positive integer.`,
        ),
      )
    }
  }
  if (field.minLength !== undefined) {
    if (!Number.isInteger(field.minLength) || field.minLength < 0) {
      issues.push(
        issue(
          `${at(where, name)}.minLength`,
          `textarea field "${name}" minLength must be a non-negative integer.`,
        ),
      )
    } else if (field.maxLength !== undefined && field.minLength > field.maxLength) {
      issues.push(
        issue(
          `${at(where, name)}.minLength`,
          `textarea field "${name}" minLength (${field.minLength}) cannot be greater than maxLength (${field.maxLength}).`,
        ),
      )
    }
  }
  return issues
}

function validateCodeField(where: string, name: string, field: CodeField): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (field.maxLength !== undefined) {
    if (!Number.isInteger(field.maxLength) || field.maxLength <= 0 || field.maxLength > 65535) {
      issues.push(
        issue(
          `${at(where, name)}.maxLength`,
          `code field "${name}" maxLength must be a positive integer up to 65535.`,
        ),
      )
    }
  }
  if (field.minLength !== undefined) {
    if (!Number.isInteger(field.minLength) || field.minLength < 0) {
      issues.push(
        issue(
          `${at(where, name)}.minLength`,
          `code field "${name}" minLength must be a non-negative integer.`,
        ),
      )
    } else if (field.maxLength !== undefined && field.minLength > field.maxLength) {
      issues.push(
        issue(
          `${at(where, name)}.minLength`,
          `code field "${name}" minLength (${field.minLength}) cannot be greater than maxLength (${field.maxLength}).`,
        ),
      )
    }
  }
  return issues
}

function validateJsonField(where: string, name: string, field: JsonField): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (field.maxBytes !== undefined) {
    if (!Number.isInteger(field.maxBytes) || field.maxBytes <= 0 || field.maxBytes > 1048576) {
      issues.push(
        issue(
          `${at(where, name)}.maxBytes`,
          `json field "${name}" maxBytes must be a positive integer up to 1048576 (1 MB).`,
        ),
      )
    }
  }
  return issues
}

function validateRadioField(where: string, name: string, field: RadioField): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (!Array.isArray(field.options) || field.options.length === 0) {
    issues.push(
      issue(at(where, name), `radio field "${name}" must have a non-empty options array.`),
    )
  }
  if (field.layout !== undefined && field.layout !== 'horizontal' && field.layout !== 'vertical') {
    issues.push(
      issue(
        `${at(where, name)}.layout`,
        `radio field "${name}" layout must be either "horizontal" or "vertical".`,
      ),
    )
  }
  return issues
}

function validatePointCoordinates(
  where: string,
  name: string,
  defaultValue: [unknown, unknown],
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  const [lng, lat] = defaultValue
  if (typeof lng !== 'number' || Number.isNaN(lng) || lng < -180 || lng > 180) {
    issues.push(
      issue(
        `${at(where, name)}.defaultValue`,
        `point field "${name}" defaultValue longitude must be a number between -180 and 180.`,
      ),
    )
  }
  if (typeof lat !== 'number' || Number.isNaN(lat) || lat < -90 || lat > 90) {
    issues.push(
      issue(
        `${at(where, name)}.defaultValue`,
        `point field "${name}" defaultValue latitude must be a number between -90 and 90.`,
      ),
    )
  }
  return issues
}

function validatePointField(where: string, name: string, field: PointField): ConfigIssue[] {
  if (field.defaultValue === undefined) return []
  if (!Array.isArray(field.defaultValue) || field.defaultValue.length !== 2) {
    return [
      issue(
        `${at(where, name)}.defaultValue`,
        `point field "${name}" defaultValue must be a 2-element tuple [longitude, latitude].`,
      ),
    ]
  }
  return validatePointCoordinates(where, name, field.defaultValue)
}

function validateSlug(slug: string, kind: 'Collection' | 'Global'): ConfigIssue[] {
  if (!SLUG.test(slug)) {
    return [
      issue(
        slugPath(kind, slug),
        `${kind} slug "${slug}" must be kebab-case: lowercase letters, digits and hyphens, starting with a letter.`,
      ),
    ]
  }
  const identifier = slugToIdentifier(slug)
  if (RESERVED_SLUGS.has(slug) || RESERVED_IDENTIFIERS.has(identifier)) {
    return [issue(slugPath(kind, slug), `${kind} slug "${slug}" is reserved.`)]
  }
  return []
}

function validateFieldName(
  where: string,
  name: string,
  isUpload = false,
  hasVersions = false,
): ConfigIssue[] {
  if (!FIELD_NAME.test(name)) {
    return [
      issue(
        at(where, name),
        `field name "${name}" must start with a letter or underscore and contain only letters, digits and underscores.`,
      ),
    ]
  }
  if (name.includes('__')) {
    return [
      issue(
        at(where, name),
        `field name "${name}" cannot contain "__" (reserved as the group-column separator).`,
      ),
    ]
  }
  if (SYSTEM_FIELD_NAMES.has(name)) {
    return [issue(at(where, name), `field name "${name}" is reserved for a system field.`)]
  }
  if (isUpload && UPLOAD_SYSTEM_FIELD_NAMES.has(name)) {
    return [
      issue(at(where, name), `field name "${name}" is reserved for an upload collection field.`),
    ]
  }
  if (hasVersions && name === 'versions') {
    return [issue(at(where, name), `field name "versions" is reserved when versions are enabled.`)]
  }
  return []
}

function validatePreview(where: string, preview: unknown): ConfigIssue[] {
  if (preview === undefined) return []
  if (typeof preview !== 'object' || preview === null || Array.isArray(preview)) {
    return [issue(`${where}.admin.preview`, `admin.preview must be an object.`)]
  }
  const obj = preview as Record<string, unknown>
  if (typeof obj.url !== 'string' || obj.url.trim() === '') {
    return [issue(`${where}.admin.preview.url`, `admin.preview.url must be a non-empty string.`)]
  }
  return []
}

function validateAdmin(where: string, collection: CollectionConfig): ConfigIssue[] {
  const known = new Set<string>([
    ...SYSTEM_FIELDS,
    ...(collection.upload ? UPLOAD_SYSTEM_FIELDS : []),
    ...Object.keys(flattenFields(collection.fields)),
  ])
  const { useAsTitle, defaultColumns = [] } = collection.admin ?? {}
  const check = (option: string) => (name: string) =>
    known.has(name)
      ? []
      : [issue(`${where}.admin.${option}`, `admin.${option} refers to unknown field "${name}".`)]

  return [
    ...(useAsTitle === undefined ? [] : check('useAsTitle')(useAsTitle)),
    ...defaultColumns.flatMap(check('defaultColumns')),
    ...validatePreview(where, collection.admin?.preview),
    ...validateActions(where, collection.admin?.actions, collection.endpoints, false),
  ]
}

function validateAccess(where: string, collection: CollectionConfig): ConfigIssue[] {
  if (!collection.access) return []
  const ops = ['read', 'create', 'update', 'delete'] as const
  const issues: ConfigIssue[] = []
  for (const op of ops) {
    const fn = collection.access[op]
    if (fn !== undefined && typeof fn !== 'function') {
      issues.push(issue(`${where}.access.${op}`, `access.${op} must be a function.`))
    }
  }
  return issues
}

function validateGlobalAccess(where: string, global: GlobalConfig): ConfigIssue[] {
  if (!global.access) return []
  const ops = ['read', 'update'] as const
  const issues: ConfigIssue[] = []
  for (const op of ops) {
    const fn = global.access[op]
    if (fn !== undefined && typeof fn !== 'function') {
      issues.push(issue(`${where}.access.${op}`, `access.${op} must be a function.`))
    }
  }
  return issues
}

const VALID_WEBHOOK_EVENTS = new Set([
  'publish',
  'unpublish',
  'create',
  'update',
  'delete',
  'change',
])

function isValidHttpUrl(str: string): boolean {
  try {
    const parsed = new URL(str)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function validateWebhookEvents(where: string, idx: number, events: unknown): ConfigIssue[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [
      issue(
        under(where, `webhooks[${idx}].events`),
        `webhooks[${idx}].events must be a non-empty array.`,
      ),
    ]
  }
  const issues: ConfigIssue[] = []
  for (const evt of events) {
    if (typeof evt !== 'string' || !VALID_WEBHOOK_EVENTS.has(evt)) {
      issues.push(
        issue(
          under(where, `webhooks[${idx}].events`),
          `webhooks[${idx}].events contains invalid event "${String(evt)}".`,
        ),
      )
    }
  }
  return issues
}

function validateWebhookCommon(where: string, idx: number, item: unknown): ConfigIssue[] {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return [issue(under(where, `webhooks[${idx}]`), `webhooks[${idx}] must be an object.`)]
  }
  const obj = item as Record<string, unknown>
  const issues: ConfigIssue[] = []

  if (typeof obj.url !== 'string' || !isValidHttpUrl(obj.url)) {
    issues.push(
      issue(
        under(where, `webhooks[${idx}].url`),
        `webhooks[${idx}].url must be a valid http or https URL.`,
      ),
    )
  }

  issues.push(...validateWebhookEvents(where, idx, obj.events))

  if (obj.secret !== undefined && typeof obj.secret !== 'string') {
    issues.push(
      issue(under(where, `webhooks[${idx}].secret`), `webhooks[${idx}].secret must be a string.`),
    )
  }

  if (obj.includeDoc !== undefined && typeof obj.includeDoc !== 'boolean') {
    issues.push(
      issue(
        under(where, `webhooks[${idx}].includeDoc`),
        `webhooks[${idx}].includeDoc must be a boolean.`,
      ),
    )
  }

  return issues
}

function validateRootWebhookCollections(
  idx: number,
  collections: unknown,
  collectionMap: Map<string, CollectionConfig>,
): ConfigIssue[] {
  if (collections === undefined || collections === '*') return []
  if (!Array.isArray(collections) || collections.length === 0) {
    return [
      issue(
        `webhooks[${idx}].collections`,
        `webhooks[${idx}].collections must be '*' or a non-empty array of collection slugs.`,
      ),
    ]
  }
  const issues: ConfigIssue[] = []
  for (const slug of collections) {
    if (typeof slug !== 'string' || !collectionMap.has(slug)) {
      issues.push(
        issue(
          `webhooks[${idx}].collections`,
          `webhooks[${idx}].collections refers to unknown collection "${String(slug)}".`,
        ),
      )
    }
  }
  return issues
}

function validateRootWebhookGlobals(
  idx: number,
  globalsOption: unknown,
  globals?: readonly GlobalConfig[],
): ConfigIssue[] {
  if (globalsOption === undefined || globalsOption === '*') return []
  const globalMap = new Set((globals ?? []).map((g) => g.slug))
  if (!Array.isArray(globalsOption) || globalsOption.length === 0) {
    return [
      issue(
        `webhooks[${idx}].globals`,
        `webhooks[${idx}].globals must be '*' or a non-empty array of global slugs.`,
      ),
    ]
  }
  const issues: ConfigIssue[] = []
  for (const slug of globalsOption) {
    if (typeof slug !== 'string' || !globalMap.has(slug)) {
      issues.push(
        issue(
          `webhooks[${idx}].globals`,
          `webhooks[${idx}].globals refers to unknown global "${String(slug)}".`,
        ),
      )
    }
  }
  return issues
}

function validateRootWebhooks(
  webhooks: unknown,
  collectionMap: Map<string, CollectionConfig>,
  globals?: readonly GlobalConfig[],
): ConfigIssue[] {
  if (webhooks === undefined) return []
  if (!Array.isArray(webhooks)) {
    return [issue('webhooks', 'webhooks must be an array.')]
  }
  const list = webhooks as readonly unknown[]
  const issues: ConfigIssue[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    issues.push(...validateWebhookCommon('', i, item))
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>
      issues.push(...validateRootWebhookCollections(i, obj.collections, collectionMap))
      issues.push(...validateRootWebhookGlobals(i, obj.globals, globals))
    }
  }
  return issues
}

function validateScopedWebhooks(where: string, webhooks: unknown): ConfigIssue[] {
  if (webhooks === undefined) return []
  if (!Array.isArray(webhooks)) {
    return [issue(under(where, `webhooks`), `webhooks must be an array.`)]
  }
  const list = webhooks as readonly unknown[]
  const issues: ConfigIssue[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    issues.push(...validateWebhookCommon(where, i, item))
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>
      if (obj.collections !== undefined) {
        issues.push(
          issue(under(where, `webhooks[${i}]`), `webhooks[${i}] cannot specify "collections".`),
        )
      }
      if (obj.globals !== undefined) {
        issues.push(
          issue(under(where, `webhooks[${i}]`), `webhooks[${i}] cannot specify "globals".`),
        )
      }
    }
  }
  return issues
}
