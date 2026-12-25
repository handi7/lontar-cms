import type { Config } from '../config/types'
import type { DocumentData } from '../database/adapter'
import type { Block, Fields } from '../fields/types'
import { flattenFields } from '../fields/flatten'
import { ValidationError } from './errors'

export function extractLocaleCodes(config: Config): string[] {
  if (!config.localization) return []
  return config.localization.locales.map((l) => (typeof l === 'string' ? l : l.code))
}

export function resolveOperationLocale(
  config: Config,
  locale?: string,
  fallbackLocale?: string | false,
): { locale?: string; fallbackLocale?: string | false } {
  const localization = config.localization
  if (!localization) {
    if (locale !== undefined && locale !== '') {
      throw new ValidationError('Validation failed', {
        issues: [{ path: 'locale', message: `Unknown locale "${locale}"` }],
      })
    }
    if (fallbackLocale !== undefined && fallbackLocale !== '') {
      throw new ValidationError('Validation failed', {
        issues: [
          {
            path: 'fallbackLocale',
            message: `Unknown fallback locale "${String(fallbackLocale)}"`,
          },
        ],
      })
    }
    return {}
  }

  const validCodes = extractLocaleCodes(config)
  const resolvedLocale = resolveRequestedLocale(locale, validCodes, localization.defaultLocale)
  const requestedFallback = resolveRequestedFallback(fallbackLocale, validCodes)
  // `localization.fallback: false` turns fallback off for every read, as it does in the adapters.
  // Otherwise resolve to the default locale now, so callers that only receive the resolved
  // `fallbackLocale` (populate, projection) behave like the adapters, which do the same.
  const resolvedFallback =
    localization.fallback === false ? false : (requestedFallback ?? localization.defaultLocale)

  return { locale: resolvedLocale, fallbackLocale: resolvedFallback }
}

function resolveRequestedLocale(
  locale: string | undefined,
  validCodes: string[],
  defaultLocale: string,
): string {
  if (locale !== undefined && locale !== '') {
    if (locale !== 'all' && !validCodes.includes(locale)) {
      throw new ValidationError('Validation failed', {
        issues: [{ path: 'locale', message: `Unknown locale "${locale}"` }],
      })
    }
    return locale
  }
  return defaultLocale
}

function resolveRequestedFallback(
  fallbackLocale: string | false | undefined,
  validCodes: string[],
): string | false | undefined {
  if (fallbackLocale === undefined || fallbackLocale === '') {
    return undefined
  }
  if (fallbackLocale === false || fallbackLocale === 'false' || fallbackLocale === 'none') {
    return false
  }
  if (validCodes.includes(fallbackLocale)) {
    return fallbackLocale
  }
  throw new ValidationError('Validation failed', {
    issues: [
      { path: 'fallbackLocale', message: `Unknown fallback locale "${String(fallbackLocale)}"` },
    ],
  })
}

export interface ProjectLocaleContext {
  locale?: string
  fallbackLocale?: string | false
  defaultLocale?: string
  allLocales?: readonly string[]
}

interface CommonFieldInfo {
  name: string
  type: string
  localized?: boolean
  fields?: unknown
  blocks?: unknown
}

function isRichTextEmpty(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const obj = value as Record<string, unknown>
  return obj.type === 'doc' && Array.isArray(obj.content) && obj.content.length === 0
}

export function isEmptyForFallback(value: unknown, field?: unknown): boolean {
  if (value === null || value === undefined || value === '') return true
  if (Array.isArray(value) && value.length === 0) return true
  const f = field as { type?: string } | undefined
  if (f?.type === 'richText' || typeof value === 'object') {
    return isRichTextEmpty(value)
  }
  return false
}

function resolveFallbackLocale(ctx: ProjectLocaleContext): string | undefined {
  if (
    ctx.fallbackLocale === false ||
    ctx.fallbackLocale === 'false' ||
    ctx.fallbackLocale === 'none'
  ) {
    return undefined
  }
  return typeof ctx.fallbackLocale === 'string' ? ctx.fallbackLocale : ctx.defaultLocale
}

function shouldFallback(
  val: unknown,
  field: unknown,
  fbLocale?: string,
  reqLocale?: string,
): boolean {
  return Boolean(fbLocale && fbLocale !== reqLocale && isEmptyForFallback(val, field))
}

function projectLocalizedScalar(
  val: unknown,
  field: unknown,
  reqLocale: string,
  fbLocale?: string,
): unknown {
  // A richText document or polymorphic reference is a plain object too. One that is already
  // projected (a create or update result, an unpublish response) is not a locale dictionary and
  // must pass through unchanged.
  if (!isPlainObject(val) || isNonLocalePlainObject(val)) {
    return val ?? null
  }
  const dict = val
  let resolved = dict[reqLocale]
  if (shouldFallback(resolved, field, fbLocale, reqLocale) && fbLocale) {
    const fallbackVal = dict[fbLocale]
    if (fallbackVal !== undefined && !isEmptyForFallback(fallbackVal, field)) {
      resolved = fallbackVal
    }
  }
  return resolved ?? null
}

function projectLocalizedContainer(val: unknown, reqLocale: string, fbLocale?: string): unknown[] {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    return Array.isArray(val) ? val : []
  }
  const dict = val as Record<string, unknown>
  let resolved = dict[reqLocale]
  if (shouldFallback(resolved, undefined, fbLocale, reqLocale) && fbLocale) {
    const fallbackVal = dict[fbLocale]
    if (fallbackVal !== undefined && !isEmptyForFallback(fallbackVal)) {
      resolved = fallbackVal
    }
  }
  return Array.isArray(resolved) ? resolved : []
}

function findBlockDef(blocks: unknown, blockType: string): Block | undefined {
  if (!Array.isArray(blocks)) return undefined
  for (const b of blocks) {
    if (typeof b === 'object' && b !== null) {
      const candidate = b as { slug?: unknown; blockType?: unknown }
      if (candidate.slug === blockType || candidate.blockType === blockType) {
        return b as Block
      }
    }
  }
  return undefined
}

function projectSubfieldContainer(
  val: unknown,
  field: CommonFieldInfo,
  ctx: ProjectLocaleContext,
): unknown[] {
  if (!Array.isArray(val)) return []
  const arr = val as readonly unknown[]
  return arr.map((item: unknown): unknown => {
    if (!item || typeof item !== 'object') return item
    if (field.type === 'blocks') {
      const blockDef = findBlockDef(
        field.blocks,
        String((item as Record<string, unknown>).blockType),
      )
      return blockDef ? projectCanonicalDoc(item as DocumentData, blockDef.fields, ctx) : item
    }
    return field.fields
      ? projectCanonicalDoc(item as DocumentData, field.fields as Fields, ctx)
      : item
  })
}

function projectFieldByType(
  val: unknown,
  field: CommonFieldInfo,
  ctx: ProjectLocaleContext,
): unknown {
  if (field.type === 'array' || field.type === 'blocks') {
    return projectSubfieldContainer(val, field, ctx)
  }
  return val
}

function projectSingleField(
  val: unknown,
  field: CommonFieldInfo,
  ctx: ProjectLocaleContext,
  reqLocale: string,
  fbLocale?: string,
): unknown {
  if (field.type === 'group' && field.fields) {
    return isPlainObject(val) ? projectCanonicalDoc(val, getGroupFields(field), ctx) : val
  }
  if (field.localized) {
    return field.type === 'array' || field.type === 'blocks'
      ? projectLocalizedContainer(val, reqLocale, fbLocale)
      : projectLocalizedScalar(val, field, reqLocale, fbLocale)
  }
  return projectFieldByType(val, field, ctx)
}

function normalizeFieldList(fields: Fields | readonly unknown[]): CommonFieldInfo[] {
  if (Array.isArray(fields)) {
    const result: CommonFieldInfo[] = []
    for (const raw of fields) {
      if (raw && typeof raw === 'object' && 'name' in raw) {
        result.push(raw as CommonFieldInfo)
      }
    }
    return result
  }
  if (fields && typeof fields === 'object') {
    return Object.entries(flattenFields(fields as Fields)).map(([name, raw]) => ({
      ...((raw && typeof raw === 'object' ? raw : {}) as CommonFieldInfo),
      name,
    }))
  }
  return []
}

/** The fields of a group. Those of a localized group are localized too, as in the adapters. */
function getGroupFields(group: CommonFieldInfo): CommonFieldInfo[] {
  const fields = normalizeFieldList(group.fields as Fields | readonly unknown[])
  return group.localized ? fields.map((field) => ({ ...field, localized: true })) : fields
}

/**
 * Drafts saved before #540 can hold a localized group as `{ id: { heading } }`, sometimes next to
 * the canonical `{ heading: { en, id } }`. Moves such edits into the fields, where they win
 * because they were made later. A key only counts as a locale if its value holds group fields.
 */
function normalizeLocalizedGroup(
  value: Record<string, unknown>,
  fields: readonly CommonFieldInfo[],
): Record<string, unknown> {
  const names = new Set(fields.map((field) => field.name))
  let result: Record<string, unknown> = {}
  const edits: Array<[locale: string, edit: Record<string, unknown>]> = []
  for (const [key, entry] of Object.entries(value)) {
    const isEdit =
      !names.has(key) && isPlainObject(entry) && Object.keys(entry).some((name) => names.has(name))
    if (isEdit) edits.push([key, entry])
    else result[key] = entry
  }
  for (const [locale, edit] of edits) result = mergeDraftLocaleData(fields, result, edit, locale)
  return result
}

/** Rewrites every localized group in a canonical document to one locale dictionary per field. */
export function normalizeLocalizedGroups(
  doc: DocumentData,
  fields: Fields | readonly unknown[],
): DocumentData {
  const result: DocumentData = { ...doc }
  for (const field of normalizeFieldList(fields)) {
    const value = doc[field.name]
    if (field.type !== 'group' || !field.fields || !isPlainObject(value)) continue
    const groupFields = getGroupFields(field)
    const group = field.localized ? normalizeLocalizedGroup(value, groupFields) : value
    result[field.name] = normalizeLocalizedGroups(group, groupFields)
  }
  return result
}

export function projectCanonicalDoc(
  canonicalDoc: DocumentData,
  fields: Fields | readonly unknown[],
  ctx: ProjectLocaleContext,
): DocumentData {
  if (!canonicalDoc || typeof canonicalDoc !== 'object' || !ctx.locale) return canonicalDoc
  const doc = normalizeLocalizedGroups(canonicalDoc, fields)
  if (ctx.locale === 'all') return doc

  const reqLocale = ctx.locale
  const fbLocale = resolveFallbackLocale(ctx)
  const fieldList = normalizeFieldList(fields)
  const projected: DocumentData = { ...doc }

  for (const field of fieldList) {
    if (field.name in doc) {
      projected[field.name] = projectSingleField(doc[field.name], field, ctx, reqLocale, fbLocale)
    }
  }

  return projected
}

function mergeLocalizedScalar(
  origVal: unknown,
  incomingVal: unknown,
  locale: string,
  defaultLocale?: string,
): Record<string, unknown> {
  const existingDict: Record<string, unknown> =
    isPlainObject(origVal) && !isNonLocalePlainObject(origVal) ? { ...origVal } : {}
  if (
    Object.keys(existingDict).length === 0 &&
    origVal !== undefined &&
    origVal !== null &&
    defaultLocale &&
    defaultLocale !== locale
  ) {
    existingDict[defaultLocale] = origVal
  }
  existingDict[locale] = incomingVal
  return existingDict
}

function mergeLocalizedContainer(
  origVal: unknown,
  incomingVal: unknown,
  locale: string,
): Record<string, unknown> {
  const existingDict: Record<string, unknown> =
    origVal && typeof origVal === 'object' && !Array.isArray(origVal)
      ? { ...(origVal as Record<string, unknown>) }
      : {}
  existingDict[locale] = Array.isArray(incomingVal) ? incomingVal : []
  return existingDict
}

function mergeSubfieldContainerItem(
  incomingItem: Record<string, unknown>,
  origArr: Array<Record<string, unknown>>,
  subFields: Fields | readonly unknown[],
  locale: string,
  defaultLocale?: string,
): Record<string, unknown> {
  const itemId =
    typeof incomingItem.id === 'string' || typeof incomingItem.id === 'number'
      ? String(incomingItem.id)
      : undefined
  const matchingOrig = itemId ? origArr.find((x) => String(x.id) === itemId) : undefined
  return keepSentKeys(
    mergeDraftLocaleData(subFields, matchingOrig ?? {}, incomingItem, locale, defaultLocale),
    incomingItem,
  )
}

/**
 * A save replaces rows as a whole, so a field that an incoming row leaves out (for example one
 * hidden by its condition) is gone. The stored row only supplies the other locales of the rest.
 */
function keepSentKeys(
  mergedRow: Record<string, unknown>,
  incomingRow: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(incomingRow).map((key) => [key, mergedRow[key]]))
}

function mergeSubfieldContainer(
  origVal: unknown,
  incomingVal: unknown,
  field: CommonFieldInfo,
  locale: string,
  defaultLocale?: string,
): unknown[] | null {
  if (incomingVal === null) return null
  if (!Array.isArray(incomingVal)) return Array.isArray(origVal) ? (origVal as unknown[]) : []
  const origArr = Array.isArray(origVal) ? (origVal as Array<Record<string, unknown>>) : []
  const incArr = incomingVal as readonly unknown[]

  return incArr.map((item: unknown): unknown => {
    if (!item || typeof item !== 'object') return item
    const incObj = item as Record<string, unknown>
    if (field.type === 'blocks') {
      const blockDef = findBlockDef(field.blocks, String(incObj.blockType))
      return blockDef
        ? mergeSubfieldContainerItem(incObj, origArr, blockDef.fields, locale, defaultLocale)
        : incObj
    }
    return field.fields
      ? mergeSubfieldContainerItem(incObj, origArr, field.fields as Fields, locale, defaultLocale)
      : incObj
  })
}

function holdsLocalizedValue(field: CommonFieldInfo): boolean {
  if (field.type === 'group') return getGroupFields(field).some(holdsLocalizedValue)
  return Boolean(field.localized)
}

function mergeDraftGroupField(
  origVal: unknown,
  incomingVal: unknown,
  group: CommonFieldInfo,
  locale: string,
  defaultLocale?: string,
): unknown {
  const fields = getGroupFields(group)
  const origGroup = isPlainObject(origVal) ? origVal : {}
  let incGroup = isPlainObject(incomingVal) ? incomingVal : {}
  // Setting a group to null clears its localized fields in this locale only.
  if (incomingVal === null) {
    if (!holdsLocalizedValue(group)) return null
    const cleared = fields.filter((field) => field.type !== 'join')
    incGroup = Object.fromEntries(cleared.map((field) => [field.name, null]))
  }
  return mergeDraftLocaleData(fields, origGroup, incGroup, locale, defaultLocale)
}

function mergeDraftNonLocalizedField(
  origVal: unknown,
  incomingVal: unknown,
  field: CommonFieldInfo,
  locale: string,
  defaultLocale?: string,
): unknown {
  if (field.type === 'array' || field.type === 'blocks') {
    return mergeSubfieldContainer(origVal, incomingVal, field, locale, defaultLocale)
  }
  return incomingVal
}

function mergeDraftSingleField(
  origVal: unknown,
  incomingVal: unknown,
  field: CommonFieldInfo,
  locale: string,
  defaultLocale?: string,
): unknown {
  if (field.type === 'group' && field.fields) {
    return mergeDraftGroupField(origVal, incomingVal, field, locale, defaultLocale)
  }
  if (field.localized) {
    return field.type === 'array' || field.type === 'blocks'
      ? mergeLocalizedContainer(origVal, incomingVal, locale)
      : mergeLocalizedScalar(origVal, incomingVal, locale, defaultLocale)
  }
  return mergeDraftNonLocalizedField(origVal, incomingVal, field, locale, defaultLocale)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// A richText document or polymorphic reference is a plain object that is not a locale
// dictionary; treating it as one would return `null` on projection or corrupt it on merge.
function isNonLocalePlainObject(value: Record<string, unknown>): boolean {
  return (
    value.type === 'doc' ||
    ('relationTo' in value && typeof value.relationTo === 'string' && 'value' in value)
  )
}

function mergeAllLocalesLocalizedValue(origVal: unknown, incomingVal: unknown): unknown {
  if (!isPlainObject(incomingVal)) return incomingVal
  const base = isPlainObject(origVal) && !isNonLocalePlainObject(origVal) ? origVal : {}
  return { ...base, ...incomingVal }
}

function mergeAllLocalesRows(
  origVal: unknown,
  incomingVal: unknown,
  field: CommonFieldInfo,
): unknown {
  if (!Array.isArray(incomingVal)) return incomingVal
  const origRows = Array.isArray(origVal) ? (origVal as Array<Record<string, unknown>>) : []
  return incomingVal.map((row: unknown): unknown => {
    if (!isPlainObject(row)) return row
    const rowId = typeof row.id === 'string' || typeof row.id === 'number' ? String(row.id) : null
    const origRow = rowId === null ? undefined : origRows.find((x) => String(x.id) === rowId)
    const rowFields =
      field.type === 'blocks'
        ? findBlockDef(field.blocks, String(row.blockType))?.fields
        : (field.fields as Fields | undefined)
    return origRow && rowFields
      ? keepSentKeys(mergeDraftAllLocalesData(rowFields, origRow, row), row)
      : row
  })
}

function mergeAllLocalesField(
  origVal: unknown,
  incomingVal: unknown,
  field: CommonFieldInfo,
): unknown {
  if (field.type === 'group' && field.fields && isPlainObject(incomingVal)) {
    return mergeDraftAllLocalesData(
      getGroupFields(field),
      isPlainObject(origVal) ? origVal : {},
      incomingVal,
    )
  }
  if (field.localized) return mergeAllLocalesLocalizedValue(origVal, incomingVal)
  if (field.type === 'array' || field.type === 'blocks') {
    return mergeAllLocalesRows(origVal, incomingVal, field)
  }
  return incomingVal
}

/**
 * Merge a canonical (`locale: 'all'`) write into the stored draft. A localized value in the body
 * only replaces the locales it names; every other stored locale is kept (ADR 0028 section 6.B).
 */
function mergeDraftAllLocalesData(
  fields: Fields | readonly unknown[],
  originalDoc: DocumentData,
  incomingData: DocumentData,
): DocumentData {
  const fieldMap = new Map<string, CommonFieldInfo>()
  for (const field of normalizeFieldList(fields)) fieldMap.set(field.name, field)

  const merged: DocumentData = { ...originalDoc }
  for (const [key, incomingVal] of Object.entries(incomingData)) {
    const field = fieldMap.get(key)
    merged[key] = field ? mergeAllLocalesField(originalDoc[key], incomingVal, field) : incomingVal
  }
  return merged
}

export function mergeDraftLocaleData(
  fields: Fields | readonly unknown[],
  storedDoc: DocumentData,
  incomingData: DocumentData,
  locale: string | undefined,
  defaultLocale?: string,
): DocumentData {
  if (!locale) {
    return { ...storedDoc, ...incomingData }
  }
  const originalDoc = normalizeLocalizedGroups(storedDoc, fields)
  if (locale === 'all') {
    return mergeDraftAllLocalesData(fields, originalDoc, incomingData)
  }

  const fieldList = normalizeFieldList(fields)
  const fieldMap = new Map<string, CommonFieldInfo>()
  for (const field of fieldList) {
    fieldMap.set(field.name, field)
  }

  const merged: DocumentData = { ...originalDoc }

  for (const [key, incomingVal] of Object.entries(incomingData)) {
    const field = fieldMap.get(key)
    if (field) {
      merged[key] = mergeDraftSingleField(
        originalDoc[key],
        incomingVal,
        field,
        locale,
        defaultLocale,
      )
    } else {
      merged[key] = incomingVal
    }
  }

  return merged
}
