import {
  flattenFields,
  generateRowId,
  repairLocaleDictionary,
  repairLocaleValue,
  type Block,
  type Field,
  type Fields,
  type GroupField,
  type LocaleRepairContext,
  type LocalizationConfig,
  type StoredDoc,
} from '@lontar/core'
import { getLocaleCodes } from './schema/table'

export interface ResolvedLocaleContext {
  requestedLocale?: string
  isAll: boolean
  fallbackLocale?: string
  allLocales: readonly string[]
  defaultLocale?: string
}

export function resolveLocaleContext(
  localization: LocalizationConfig | undefined,
  locale?: string,
  fallbackLocale?: string | false,
): ResolvedLocaleContext {
  if (!localization) {
    return {
      requestedLocale: locale,
      isAll: locale === 'all',
      fallbackLocale: undefined,
      allLocales: [],
      defaultLocale: undefined,
    }
  }
  const allLocales = getLocaleCodes(localization)
  const defaultLocale = localization.defaultLocale
  const requested = locale ?? defaultLocale
  const isAll = requested === 'all'

  let fbLocale: string | undefined = undefined
  if (
    !isAll &&
    fallbackLocale !== false &&
    fallbackLocale !== 'none' &&
    localization.fallback !== false
  ) {
    fbLocale = typeof fallbackLocale === 'string' ? fallbackLocale : defaultLocale
  }

  return {
    requestedLocale: requested,
    isAll,
    fallbackLocale: fbLocale,
    allLocales,
    defaultLocale,
  }
}

/** How to repair content that was damaged before #541. */
export function getRepairContext(locales: readonly string[]): LocaleRepairContext {
  // MySQL stored a dictionary in a text column as this text, so the content itself is gone.
  return { locales, lostText: '[object Object]' }
}

function isRichTextEmpty(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const obj = value as Record<string, unknown>
  return obj.type === 'doc' && Array.isArray(obj.content) && obj.content.length === 0
}

export function isEmptyForFallback(value: unknown, field?: Field): boolean {
  if (value === null || value === undefined || value === '') return true
  if (Array.isArray(value) && value.length === 0) return true
  if (field?.type === 'richText' || typeof value === 'object') {
    return isRichTextEmpty(value)
  }
  return false
}

function parseCoordinate(val: unknown): number | null {
  if (val === null || val === undefined) return null
  const num = Number(val)
  return Number.isNaN(num) ? null : num
}

function extractCoordinates(val: unknown): [number | null, number | null] | null {
  if (val === null) return [null, null]
  if (Array.isArray(val) && val.length === 2) {
    return [parseCoordinate(val[0]), parseCoordinate(val[1])]
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>
    const lng = obj.lng ?? obj.longitude
    const lat = obj.lat ?? obj.latitude
    return [parseCoordinate(lng), parseCoordinate(lat)]
  }
  return null
}

export function flattenPointValue(val: unknown, colName: string): Record<string, unknown> {
  const coords = extractCoordinates(val)
  if (!coords) return {}
  return {
    [`${colName}__lng`]: coords[0],
    [`${colName}__lat`]: coords[1],
  }
}

export function extractPolymorphicFromRow(
  row: Record<string, unknown>,
  colRelTo: string,
  colId: string,
): { relationTo: string; value: number } | null {
  const relTo = row[colRelTo]
  const rawId = row[colId]
  if (typeof relTo !== 'string' || !relTo || rawId === null || rawId === undefined) {
    return null
  }
  const num = Number(rawId)
  if (Number.isNaN(num)) return null
  return { relationTo: relTo, value: num }
}

function parsePositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const num = Number(raw)
  return Number.isNaN(num) ? null : num
}

function parsePolymorphicInput(
  val: unknown,
): { relationTo: string | null; id: number | null } | null {
  if (val === null || val === '') return { relationTo: null, id: null }
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null
  const obj = val as Record<string, unknown>
  const relTo = typeof obj.relationTo === 'string' && obj.relationTo ? obj.relationTo : null
  const id = parsePositiveInt(obj.value)
  return relTo && id !== null ? { relationTo: relTo, id } : { relationTo: null, id: null }
}

export function flattenPolymorphicValue(val: unknown, colName: string): Record<string, unknown> {
  const parsed = parsePolymorphicInput(val)
  if (!parsed) return {}
  return {
    [`${colName}__relation_to`]: parsed.relationTo,
    [`${colName}__id`]: parsed.id,
  }
}

function extractPointFromRow(
  row: Record<string, unknown>,
  colLng: string,
  colLat: string,
): [number, number] | null {
  const lng = row[colLng]
  const lat = row[colLat]
  if ((lng === null || lng === undefined) && (lat === null || lat === undefined)) {
    return null
  }
  return [Number(lng), Number(lat)]
}

function extractRawValue(row: Record<string, unknown>, colName: string): unknown {
  const val = row[colName]
  return val instanceof Date ? val.toISOString() : (val ?? null)
}

/** Reads the column of one locale, repairing content that was damaged before #541. */
function readLocaleValue(
  row: Record<string, unknown>,
  colName: string,
  locale: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
): unknown {
  const raw = extractRawValue(row, `${colName}_${locale}`)
  return repairLocaleValue(raw, field, locale, getRepairContext(localeCtx.allLocales))
}

function resolveLocalizedScalar(
  row: Record<string, unknown>,
  colName: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
): unknown {
  if (localeCtx.isAll) {
    const dict: Record<string, unknown> = {}
    for (const loc of localeCtx.allLocales) {
      dict[loc] = readLocaleValue(row, colName, loc, field, localeCtx)
    }
    return dict
  }

  const requestedLoc = localeCtx.requestedLocale
  let val = requestedLoc ? readLocaleValue(row, colName, requestedLoc, field, localeCtx) : null
  if (
    isEmptyForFallback(val, field) &&
    localeCtx.fallbackLocale &&
    localeCtx.fallbackLocale !== requestedLoc
  ) {
    val = readLocaleValue(row, colName, localeCtx.fallbackLocale, field, localeCtx)
  }
  return val
}

function parseJsonValue(val: unknown): unknown {
  if (val === '' || val === null || val === undefined) return null
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as unknown
    } catch {
      return null
    }
  }
  return val
}

function resolveFallbackValue(
  d: Record<string, unknown>,
  field: Field,
  localeCtx: ResolvedLocaleContext,
): unknown {
  const req = localeCtx.requestedLocale
  let val = req ? d[req] : undefined
  if (
    isEmptyForFallback(val, field) &&
    localeCtx.fallbackLocale &&
    localeCtx.fallbackLocale !== req
  ) {
    val = d[localeCtx.fallbackLocale]
  }
  return val ?? null
}

function getSubfieldLocaleValue(
  loc: string,
  val: unknown,
  existing: Record<string, unknown> | null,
  defaultLoc: string | undefined,
): unknown {
  if (existing && loc in existing) {
    return existing[loc]
  }
  if (!existing && loc === defaultLoc && val !== undefined && val !== null) {
    return val
  }
  return null
}

function formatSubfieldAllLocales(
  val: unknown,
  localeCtx: ResolvedLocaleContext,
): Record<string, unknown> {
  const dict: Record<string, unknown> = {}
  const isObject = typeof val === 'object' && val !== null && !Array.isArray(val)
  const existing = isObject ? (val as Record<string, unknown>) : null
  const defaultLoc = localeCtx.defaultLocale ?? localeCtx.allLocales[0]
  for (const loc of localeCtx.allLocales) {
    dict[loc] = getSubfieldLocaleValue(loc, val, existing, defaultLoc)
  }
  return dict
}

function projectLocalizedSubfield(
  val: unknown,
  field: Field,
  localeCtx: ResolvedLocaleContext,
): unknown {
  if (localeCtx.isAll) {
    return formatSubfieldAllLocales(val, localeCtx)
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return resolveFallbackValue(val as Record<string, unknown>, field, localeCtx)
  }
  return val === undefined ? null : val
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function projectSingleSubfield(
  val: unknown,
  field: Field,
  localeCtx: ResolvedLocaleContext,
  parentLocalized: boolean,
): unknown {
  const isLocalized = parentLocalized || Boolean(field.localized)
  if (field.type === 'group' && isPlainObject(val)) {
    return projectJsonSubfields(val, field.fields, localeCtx, isLocalized)
  }
  if (isLocalized) {
    const repaired = repairLocaleDictionary(val, field, getRepairContext(localeCtx.allLocales))
    return projectLocalizedSubfield(repaired, field, localeCtx)
  }
  if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(val)) {
    return projectJsonArray(val, field.type === 'blocks' ? field.blocks : field.fields, localeCtx)
  }
  return val
}

function projectJsonSubfields(
  item: Record<string, unknown>,
  fields: Fields,
  localeCtx: ResolvedLocaleContext,
  parentLocalized = false,
): Record<string, unknown> {
  const projected = { ...item }
  for (const [name, field] of Object.entries(fields)) {
    projected[name] = projectSingleSubfield(projected[name], field, localeCtx, parentLocalized)
  }
  return projected
}

function findBlockDef(blocks: readonly Block[], blockType: string): Block | undefined {
  return blocks.find((b) => b.slug === blockType)
}

function projectJsonArray(
  arr: unknown[],
  fields: Fields | readonly Block[],
  localeCtx: ResolvedLocaleContext,
): unknown[] {
  const isBlocks = Array.isArray(fields)
  return arr.map((item: unknown): unknown => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const obj = item as Record<string, unknown>
    if (isBlocks) {
      const block = findBlockDef(fields as readonly Block[], String(obj.blockType))
      return block ? projectJsonSubfields(obj, block.fields, localeCtx) : obj
    }
    return projectJsonSubfields(obj, fields as Fields, localeCtx)
  })
}

function resolveLocalizedJsonArray(
  row: Record<string, unknown>,
  colName: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
): unknown {
  if (localeCtx.isAll) {
    const dict: Record<string, unknown> = {}
    for (const loc of localeCtx.allLocales) {
      dict[loc] = parseJsonValue(row[`${colName}_${loc}`])
    }
    return dict
  }
  const req = localeCtx.requestedLocale
  let val = parseJsonValue(req ? row[`${colName}_${req}`] : null)
  if (
    isEmptyForFallback(val, field) &&
    localeCtx.fallbackLocale &&
    localeCtx.fallbackLocale !== req
  ) {
    val = parseJsonValue(row[`${colName}_${localeCtx.fallbackLocale}`])
  }
  return val
}

function resolveJsonArrayValue(
  row: Record<string, unknown>,
  colName: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
): unknown {
  if (field.localized && localeCtx.allLocales.length > 0) {
    return resolveLocalizedJsonArray(row, colName, field, localeCtx)
  }

  const rawJson = parseJsonValue(row[colName])
  if (!Array.isArray(rawJson)) return rawJson
  const subFields = field.type === 'blocks' ? field.blocks : (field as { fields: Fields }).fields
  return projectJsonArray(rawJson, subFields, localeCtx)
}

function resolveScalarFieldValue(
  row: Record<string, unknown>,
  colName: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
  isFieldLocalized: boolean,
): { value: unknown; hasValue: boolean } {
  const val =
    isFieldLocalized && localeCtx.allLocales.length > 0
      ? resolveLocalizedScalar(row, colName, field, localeCtx)
      : extractRawValue(row, colName)
  return { value: val, hasValue: val !== null && val !== undefined }
}

function resolveJsonFieldValue(
  row: Record<string, unknown>,
  colName: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
  isFieldLocalized: boolean,
): { value: unknown; hasValue: boolean } {
  if (isFieldLocalized && localeCtx.allLocales.length > 0) {
    const val = resolveLocalizedJsonArray(row, colName, field, localeCtx)
    return { value: val, hasValue: val !== null && val !== undefined }
  }
  const val = parseJsonValue(row[colName])
  return { value: val, hasValue: val !== null && val !== undefined }
}

function resolvePointFieldValue(
  row: Record<string, unknown>,
  colName: string,
  _field: Field,
  localeCtx: ResolvedLocaleContext,
  isFieldLocalized: boolean,
): { value: unknown; hasValue: boolean } {
  if (isFieldLocalized && localeCtx.allLocales.length > 0) {
    if (localeCtx.isAll) {
      const dict: Record<string, unknown> = {}
      for (const loc of localeCtx.allLocales) {
        dict[loc] = extractPointFromRow(row, `${colName}__lng_${loc}`, `${colName}__lat_${loc}`)
      }
      return { value: dict, hasValue: true }
    }
    const req = localeCtx.requestedLocale
    let val = req
      ? extractPointFromRow(row, `${colName}__lng_${req}`, `${colName}__lat_${req}`)
      : null
    if (val === null && localeCtx.fallbackLocale && localeCtx.fallbackLocale !== req) {
      val = extractPointFromRow(
        row,
        `${colName}__lng_${localeCtx.fallbackLocale}`,
        `${colName}__lat_${localeCtx.fallbackLocale}`,
      )
    }
    return { value: val, hasValue: val !== null }
  }
  const val = extractPointFromRow(row, `${colName}__lng`, `${colName}__lat`)
  return { value: val, hasValue: val !== null }
}

function resolvePolymorphicFieldValue(
  row: Record<string, unknown>,
  colName: string,
  _field: Field,
  localeCtx: ResolvedLocaleContext,
  isFieldLocalized: boolean,
): { value: unknown; hasValue: boolean } {
  if (isFieldLocalized && localeCtx.allLocales.length > 0) {
    if (localeCtx.isAll) {
      const dict: Record<string, unknown> = {}
      for (const loc of localeCtx.allLocales) {
        dict[loc] = extractPolymorphicFromRow(
          row,
          `${colName}__relation_to_${loc}`,
          `${colName}__id_${loc}`,
        )
      }
      return { value: dict, hasValue: true }
    }
    const req = localeCtx.requestedLocale
    let val = req
      ? extractPolymorphicFromRow(row, `${colName}__relation_to_${req}`, `${colName}__id_${req}`)
      : null
    if (val === null && localeCtx.fallbackLocale && localeCtx.fallbackLocale !== req) {
      val = extractPolymorphicFromRow(
        row,
        `${colName}__relation_to_${localeCtx.fallbackLocale}`,
        `${colName}__id_${localeCtx.fallbackLocale}`,
      )
    }
    return { value: val, hasValue: val !== null }
  }
  const val = extractPolymorphicFromRow(row, `${colName}__relation_to`, `${colName}__id`)
  return { value: val, hasValue: val !== null }
}

function resolveRelationshipFieldValue(
  row: Record<string, unknown>,
  colName: string,
  field: Field & { type: 'relationship' },
  localeCtx: ResolvedLocaleContext,
  isFieldLocalized: boolean,
): { value: unknown; hasValue: boolean } {
  if (field.hasMany) {
    return { value: undefined, hasValue: false }
  }
  if (Array.isArray(field.relationTo)) {
    return resolvePolymorphicFieldValue(row, colName, field, localeCtx, isFieldLocalized)
  }
  return resolveScalarFieldValue(row, colName, field, localeCtx, isFieldLocalized)
}

function resolveFieldValue(
  row: Record<string, unknown>,
  colName: string,
  field: Field,
  localeCtx: ResolvedLocaleContext,
  parentLocalized = false,
): { value: unknown; hasValue: boolean } {
  if (field.type === 'join') {
    return { value: undefined, hasValue: false }
  }
  const isFieldLocalized = Boolean(parentLocalized || field.localized)
  if (field.type === 'group') {
    const nested = projectGroup(row, colName, field, localeCtx, isFieldLocalized)
    return { value: nested, hasValue: nested !== null }
  }
  if (field.type === 'point') {
    return resolvePointFieldValue(row, colName, field, localeCtx, isFieldLocalized)
  }
  if (field.type === 'relationship') {
    return resolveRelationshipFieldValue(row, colName, field, localeCtx, isFieldLocalized)
  }
  if (field.type === 'array' || field.type === 'blocks') {
    const jsonVal = resolveJsonArrayValue(row, colName, field, localeCtx)
    return { value: jsonVal, hasValue: jsonVal !== null }
  }
  if (field.type === 'json') {
    return resolveJsonFieldValue(row, colName, field, localeCtx, isFieldLocalized)
  }
  return resolveScalarFieldValue(row, colName, field, localeCtx, isFieldLocalized)
}

function projectGroup(
  row: Record<string, unknown>,
  prefix: string,
  groupField: GroupField,
  localeCtx: ResolvedLocaleContext,
  parentLocalized = false,
): Record<string, unknown> | null {
  const result: Record<string, unknown> = {}
  let hasAnyNonNull = false
  const isLocalized = Boolean(parentLocalized || groupField.localized)
  for (const [subName, subField] of Object.entries(groupField.fields)) {
    const colName = `${prefix}__${subName}`
    const { value, hasValue } = resolveFieldValue(row, colName, subField, localeCtx, isLocalized)
    result[subName] = value
    if (hasValue) {
      hasAnyNonNull = true
    }
  }
  if (!hasAnyNonNull && !groupField.required) {
    return null
  }
  return result
}

const SYSTEM_FIELDS_TO_PRESERVE = new Set([
  'id',
  'createdAt',
  'updatedAt',
  '_status',
  'filename',
  'url',
  'mimeType',
  'filesize',
  'width',
  'height',
  'sizes',
])

function convertSystemField(key: string, value: unknown): unknown {
  if (key === 'id') return Number(value)
  if (key === 'createdAt' || key === 'updatedAt') {
    if (value instanceof Date) return value.toISOString()
    if (typeof value === 'string') return value
    return ''
  }
  return value instanceof Date ? value.toISOString() : value
}

export function projectStoredDoc(
  row: Record<string, unknown>,
  fields: Fields | undefined,
  localeCtx: ResolvedLocaleContext,
): StoredDoc {
  if (!fields) {
    return row as StoredDoc
  }
  const flatFields = flattenFields(fields)
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    if (SYSTEM_FIELDS_TO_PRESERVE.has(key)) {
      result[key] = convertSystemField(key, value)
    }
  }
  for (const [fieldName, field] of Object.entries(flatFields)) {
    const { value } = resolveFieldValue(row, fieldName, field, localeCtx)
    if (value !== undefined) {
      result[fieldName] = value
    }
  }
  return result as StoredDoc
}

function normalizeDateString(str: string): string {
  const trimmed = str.trim()
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    return `${trimmed.replace(' ', 'T')}Z`
  }
  return trimmed
}

export function sanitizeDate(value: unknown): unknown {
  if (value === '' || value === null || value === undefined) return null
  if (typeof value === 'string') {
    return new Date(normalizeDateString(value))
  }
  return value
}

export function sanitizeRichText(value: unknown): unknown {
  if (value === '' || value === null || value === undefined) return null
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  return value
}

function normalizePolyRefItem(item: unknown): { relationTo: string; value: number } | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const obj = item as Record<string, unknown>
  if (typeof obj.relationTo !== 'string' || !obj.relationTo) return null
  const num = Number(obj.value)
  if (Number.isNaN(num)) return null
  return { relationTo: obj.relationTo, value: num }
}

function sanitizePolymorphicRelationship(hasMany: boolean | undefined, value: unknown): unknown {
  if (hasMany) {
    return Array.isArray(value)
      ? value.map(normalizePolyRefItem).filter((x): x is NonNullable<typeof x> => x !== null)
      : []
  }
  return normalizePolyRefItem(value)
}

export function sanitizeRelationship(field: Field | undefined, value: unknown): unknown {
  if (value === '' || value === null || value === undefined) return null
  if (field?.type === 'relationship') {
    if (Array.isArray(field.relationTo)) {
      return sanitizePolymorphicRelationship(field.hasMany, value)
    }
    if (field.hasMany) {
      return Array.isArray(value) ? value.map((v) => Number(v)).filter((n) => !Number.isNaN(n)) : []
    }
  }
  const num = Number(value)
  return Number.isNaN(num) ? null : num
}

export function sanitizeFieldValue(field: Field | undefined, value: unknown): unknown {
  if (!field) return value
  switch (field.type) {
    case 'date':
      return sanitizeDate(value)
    case 'richText':
      return sanitizeRichText(value)
    case 'relationship':
      return sanitizeRelationship(field, value)
    default:
      return value
  }
}

/** A richText document and a polymorphic reference are objects too, but not dictionaries. */
function isLocaleDictionary(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false
  return value.type !== 'doc' && !('relationTo' in value && 'value' in value)
}

/** What a row already holds per locale. A value from before `localized` counts as the default. */
function toLocaleDictionary(
  existing: unknown,
  localeCtx: ResolvedLocaleContext,
): Record<string, unknown> {
  if (existing === null || existing === undefined) return {}
  if (isLocaleDictionary(existing)) return existing
  return localeCtx.defaultLocale ? { [localeCtx.defaultLocale]: existing } : {}
}

/** Writes a localized value inside a row, which is stored as a dictionary of locales. */
function mergeSubfieldValue(
  existing: unknown,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
  sanitize: (localeValue: unknown) => unknown,
): unknown {
  if (localeCtx.isAll) {
    if (!isLocaleDictionary(value)) return sanitize(value)
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        localeCtx.allLocales.includes(key) ? sanitize(entry) : entry,
      ]),
    )
  }
  const loc = localeCtx.requestedLocale
  if (!loc) return sanitize(value)
  return { ...toLocaleDictionary(existing, localeCtx), [loc]: sanitize(value) }
}

function processNestedGroupSubfield(
  result: Record<string, unknown>,
  existingItem: Record<string, unknown> | undefined,
  subName: string,
  subField: GroupField,
  localeCtx: ResolvedLocaleContext,
  isLocalized: boolean,
): void {
  const existing = existingItem?.[subName]
  const existingGroup = isPlainObject(existing) ? existing : undefined
  let group = result[subName]
  // Setting a localized group to null clears it in this locale only.
  if (group === null && isLocalized && !localeCtx.isAll && existingGroup) {
    group = Object.fromEntries(Object.keys(subField.fields).map((name) => [name, null]))
  }
  if (isPlainObject(group)) {
    result[subName] = processItemSubfields(
      group,
      existingGroup,
      subField.fields,
      localeCtx,
      isLocalized,
    )
  }
}

function processNestedContainerSubfield(
  result: Record<string, unknown>,
  existingItem: Record<string, unknown> | undefined,
  subName: string,
  subField: Field,
  localeCtx: ResolvedLocaleContext,
  isLocalized: boolean,
): void {
  const subSubFields =
    subField.type === 'blocks' ? subField.blocks : (subField as { fields: Fields }).fields
  const existing = existingItem?.[subName]
  result[subName] = isLocalized
    ? // Fields inside a localized container can't be localized, so there is nothing to merge.
      mergeSubfieldValue(existing, result[subName], localeCtx, (items) =>
        processContainerItems(items, subSubFields, localeCtx),
      )
    : processContainerItems(result[subName], subSubFields, localeCtx, existing)
}

function processSubfieldEntry(
  result: Record<string, unknown>,
  existingItem: Record<string, unknown> | undefined,
  subName: string,
  subField: Field,
  localeCtx: ResolvedLocaleContext,
  parentLocalized: boolean,
): void {
  const isLocalized =
    (parentLocalized || Boolean(subField.localized)) && localeCtx.allLocales.length > 0
  if (subField.type === 'group') {
    processNestedGroupSubfield(result, existingItem, subName, subField, localeCtx, isLocalized)
  } else if (subField.type === 'array' || subField.type === 'blocks') {
    processNestedContainerSubfield(result, existingItem, subName, subField, localeCtx, isLocalized)
  } else if (isLocalized) {
    result[subName] = mergeSubfieldValue(
      existingItem?.[subName],
      result[subName],
      localeCtx,
      (value) => sanitizeFieldValue(subField, value),
    )
  } else {
    result[subName] = sanitizeFieldValue(subField, result[subName])
  }
}

function processItemSubfields(
  item: Record<string, unknown>,
  existingItem: Record<string, unknown> | undefined,
  fields: Fields,
  localeCtx: ResolvedLocaleContext,
  parentLocalized = false,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...item }
  if (!result.id) {
    result.id = generateRowId()
  }
  for (const [subName, subField] of Object.entries(fields)) {
    if (subName in result) {
      processSubfieldEntry(result, existingItem, subName, subField, localeCtx, parentLocalized)
    }
  }
  return result
}

export function processContainerItems(
  items: unknown,
  fields: Fields | readonly Block[],
  localeCtx: ResolvedLocaleContext,
  existingItems?: unknown,
): unknown[] | null {
  const arr = parseJsonValue(items)
  if (!Array.isArray(arr)) return null
  const existingArr: unknown[] = Array.isArray(existingItems) ? existingItems : []
  const isBlocks = Array.isArray(fields)

  return arr.map((item: unknown): unknown => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const obj = item as Record<string, unknown>
    const existingObj = existingArr.find(
      (x) =>
        x &&
        typeof x === 'object' &&
        !Array.isArray(x) &&
        (x as Record<string, unknown>).id === obj.id,
    ) as Record<string, unknown> | undefined

    if (isBlocks) {
      const blockDef = findBlockDef(fields as readonly Block[], String(obj.blockType))
      return blockDef ? processItemSubfields(obj, existingObj, blockDef.fields, localeCtx) : obj
    }
    return processItemSubfields(obj, existingObj, fields as Fields, localeCtx)
  })
}

function sanitizeScalarAllLocales(
  clean: Record<string, unknown>,
  key: string,
  field: Field,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const [loc, locVal] of Object.entries(value as Record<string, unknown>)) {
    if (localeCtx.allLocales.includes(loc)) {
      clean[`${key}_${loc}`] = sanitizeFieldValue(field, locVal)
    }
  }
}

function sanitizeLocalizedScalarField(
  clean: Record<string, unknown>,
  key: string,
  field: Field,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
): void {
  if (localeCtx.isAll) {
    sanitizeScalarAllLocales(clean, key, field, value, localeCtx)
    return
  }
  const loc = localeCtx.requestedLocale
  if (loc) {
    clean[`${key}_${loc}`] = sanitizeFieldValue(field, value)
  }
}

function sanitizeLocalizedContainerField(
  clean: Record<string, unknown>,
  key: string,
  field: Field,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
): void {
  const subFields = field.type === 'blocks' ? field.blocks : (field as { fields: Fields }).fields
  if (localeCtx.isAll) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [loc, locVal] of Object.entries(value as Record<string, unknown>)) {
        if (localeCtx.allLocales.includes(loc)) {
          clean[`${key}_${loc}`] = processContainerItems(locVal, subFields, localeCtx)
        }
      }
    }
    return
  }
  const loc = localeCtx.requestedLocale
  if (loc) {
    clean[`${key}_${loc}`] = processContainerItems(value, subFields, localeCtx)
  }
}

function clearFlattenedColumns(
  clean: Record<string, unknown>,
  colKeys: readonly string[],
  localeCtx: ResolvedLocaleContext,
  isLoc: boolean,
): void {
  for (const colKey of colKeys) {
    if (isLoc) {
      if (localeCtx.isAll) {
        for (const loc of localeCtx.allLocales) {
          clean[`${colKey}_${loc}`] = null
        }
      } else if (localeCtx.requestedLocale) {
        clean[`${colKey}_${localeCtx.requestedLocale}`] = null
      }
    } else {
      clean[colKey] = null
    }
  }
}

function clearGroupFields(
  clean: Record<string, unknown>,
  fields: Fields,
  localeCtx: ResolvedLocaleContext,
  prefix: string,
  parentLocalized: boolean,
): void {
  for (const [subKey, subField] of Object.entries(fields)) {
    const fullCol = resolveFullKey(prefix, subKey)
    const isLoc = Boolean(parentLocalized || subField.localized)
    if (subField.type === 'group') {
      clearGroupFields(clean, subField.fields, localeCtx, fullCol, isLoc)
    } else if (subField.type === 'relationship' && subField.hasMany) {
      continue
    } else if (subField.type === 'point') {
      clearFlattenedColumns(clean, [`${fullCol}__lng`, `${fullCol}__lat`], localeCtx, isLoc)
    } else if (subField.type === 'relationship' && Array.isArray(subField.relationTo)) {
      clearFlattenedColumns(clean, [`${fullCol}__relation_to`, `${fullCol}__id`], localeCtx, isLoc)
    } else {
      clearFlattenedColumns(clean, [fullCol], localeCtx, isLoc)
    }
  }
}

function sanitizeGroupField(
  clean: Record<string, unknown>,
  key: string,
  field: GroupField,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
  existingDoc: Record<string, unknown> | undefined,
  fullKey: string,
  isLoc: boolean,
): void {
  if (value === null) {
    clearGroupFields(clean, field.fields, localeCtx, fullKey, isLoc)
    return
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const existingGroup = existingDoc?.[key] as Record<string, unknown> | undefined
    sanitizeEntries(
      clean,
      field.fields,
      value as Record<string, unknown>,
      localeCtx,
      existingGroup,
      fullKey,
      isLoc,
    )
  }
}

function sanitizeLocalizedField(
  clean: Record<string, unknown>,
  fullKey: string,
  field: Field,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
): void {
  if (field.type === 'array' || field.type === 'blocks') {
    sanitizeLocalizedContainerField(clean, fullKey, field, value, localeCtx)
  } else {
    sanitizeLocalizedScalarField(clean, fullKey, field, value, localeCtx)
  }
}

function sanitizeStandardField(
  clean: Record<string, unknown>,
  fullKey: string,
  field: Field,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
  existingVal?: unknown,
): void {
  if (field.type === 'array' || field.type === 'blocks') {
    const subFields = field.type === 'blocks' ? field.blocks : field.fields
    clean[fullKey] = processContainerItems(value, subFields, localeCtx, existingVal)
    return
  }
  clean[fullKey] = sanitizeFieldValue(field, value)
}

function resolveFullKey(prefix: string, key: string): string {
  return prefix ? `${prefix}__${key}` : key
}

function shouldSkipField(field?: Field): boolean {
  return Boolean(field?.type === 'join' || (field?.type === 'relationship' && field.hasMany))
}

function sanitizePointField(
  clean: Record<string, unknown>,
  fullKey: string,
  _field: Field,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
  isLocalized: boolean,
): void {
  if (!isLocalized || localeCtx.allLocales.length === 0) {
    Object.assign(clean, flattenPointValue(value, fullKey))
    return
  }
  if (localeCtx.isAll) {
    if (!value || typeof value !== 'object') return
    const dict = value as Record<string, unknown>
    for (const loc of localeCtx.allLocales) {
      if (loc in dict) {
        const pt = dict[loc]
        const flat = flattenPointValue(pt, fullKey)
        clean[`${fullKey}__lng_${loc}`] = flat[`${fullKey}__lng`]
        clean[`${fullKey}__lat_${loc}`] = flat[`${fullKey}__lat`]
      }
    }
    return
  }
  const loc = localeCtx.requestedLocale
  if (loc) {
    const flat = flattenPointValue(value, fullKey)
    clean[`${fullKey}__lng_${loc}`] = flat[`${fullKey}__lng`]
    clean[`${fullKey}__lat_${loc}`] = flat[`${fullKey}__lat`]
  }
}

function sanitizeSinglePolymorphicField(
  clean: Record<string, unknown>,
  fullKey: string,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
  isLocalized: boolean,
): void {
  if (!isLocalized || localeCtx.allLocales.length === 0) {
    Object.assign(clean, flattenPolymorphicValue(value, fullKey))
    return
  }
  if (localeCtx.isAll) {
    if (!value || typeof value !== 'object') return
    const dict = value as Record<string, unknown>
    for (const loc of localeCtx.allLocales) {
      if (loc in dict) {
        const flat = flattenPolymorphicValue(dict[loc], fullKey)
        clean[`${fullKey}__relation_to_${loc}`] = flat[`${fullKey}__relation_to`]
        clean[`${fullKey}__id_${loc}`] = flat[`${fullKey}__id`]
      }
    }
    return
  }
  const loc = localeCtx.requestedLocale
  if (loc) {
    const flat = flattenPolymorphicValue(value, fullKey)
    clean[`${fullKey}__relation_to_${loc}`] = flat[`${fullKey}__relation_to`]
    clean[`${fullKey}__id_${loc}`] = flat[`${fullKey}__id`]
  }
}

function isSinglePolymorphicField(field: Field): boolean {
  return field.type === 'relationship' && !field.hasMany && Array.isArray(field.relationTo)
}

function sanitizeFieldEntry(
  clean: Record<string, unknown>,
  fields: Fields,
  key: string,
  value: unknown,
  localeCtx: ResolvedLocaleContext,
  existingDoc: Record<string, unknown> | undefined,
  prefix: string,
  parentLocalized: boolean,
): void {
  const field = fields[key]
  if (!field) {
    clean[key] = value
    return
  }
  if (shouldSkipField(field)) return
  const fullKey = resolveFullKey(prefix, key)
  const isLoc = parentLocalized || Boolean(field.localized)

  if (field.type === 'group') {
    sanitizeGroupField(clean, key, field, value, localeCtx, existingDoc, fullKey, isLoc)
    return
  }
  if (field.type === 'point') {
    sanitizePointField(clean, fullKey, field, value, localeCtx, isLoc)
    return
  }
  if (isSinglePolymorphicField(field)) {
    sanitizeSinglePolymorphicField(clean, fullKey, value, localeCtx, isLoc)
    return
  }
  if (isLoc && localeCtx.allLocales.length > 0) {
    sanitizeLocalizedField(clean, fullKey, field, value, localeCtx)
    return
  }
  sanitizeStandardField(clean, fullKey, field, value, localeCtx, existingDoc?.[key])
}

function sanitizeEntries(
  clean: Record<string, unknown>,
  fields: Fields,
  data: Record<string, unknown>,
  localeCtx: ResolvedLocaleContext,
  existingDoc: Record<string, unknown> | undefined,
  prefix: string,
  parentLocalized: boolean,
): void {
  for (const [key, value] of Object.entries(data)) {
    if (key === 'id' || key === 'createdAt' || key === 'updatedAt') continue
    sanitizeFieldEntry(clean, fields, key, value, localeCtx, existingDoc, prefix, parentLocalized)
  }
}

export function sanitizeDataWithLocale(
  fields: Fields,
  data: Record<string, unknown>,
  localeCtx: ResolvedLocaleContext,
  existingDoc?: Record<string, unknown>,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {}
  sanitizeEntries(clean, flattenFields(fields), data, localeCtx, existingDoc, '', false)
  return clean
}
