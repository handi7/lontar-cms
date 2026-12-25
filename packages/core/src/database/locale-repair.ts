import { flattenFields } from '../fields/flatten'
import type { Block, Field, Fields } from '../fields/types'
import type { DocumentData } from './adapter'

// Before #541, saving a draft of a document that was never published could write the dictionary of
// every locale (`{ en, id }`) as the value of one locale. Adapters pass what they read through
// these functions, so that damaged content reads correctly. The next save stores it repaired.

type LocaleDictionary = Record<string, unknown>

const TEXT_TYPES = new Set(['text', 'textarea', 'email', 'slug', 'select', 'radio'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export interface LocaleRepairContext {
  locales: readonly string[]
  /** What a text column holds when the database could not store the dictionary, if known. */
  lostText?: string
}

const LOCALE_CODE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4})?$/

function isLocaleKey(key: string, locales: readonly string[]): boolean {
  return locales.includes(key) || LOCALE_CODE.test(key)
}

/**
 * PostgreSQL stored the dictionary in a text column as compact JSON. Only text that the old code
 * can have produced counts, so JSON that an editor typed is left alone. Keys can be in any order,
 * because `jsonb` sorts them, and can include locales that have left the config since.
 */
function parseTextDictionary(
  value: string,
  locale: string,
  locales: readonly string[],
): LocaleDictionary | null {
  if (!value.startsWith('{"')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || !(locale in parsed)) return null
  const keys = Object.keys(parsed)
  const isDamage =
    keys.filter((key) => locales.includes(key)).length > 1 &&
    keys.every((key) => isLocaleKey(key, locales)) &&
    Object.values(parsed).every((entry) => entry === null || typeof entry === 'string') &&
    JSON.stringify(parsed) === value
  return isDamage ? parsed : null
}

function repairText(
  value: string,
  field: Field,
  locale: string,
  context: LocaleRepairContext,
): unknown {
  if (!TEXT_TYPES.has(field.type)) return value
  if (value === context.lostText) return null
  const dictionary = parseTextDictionary(value, locale, context.locales)
  return dictionary ? repairLocaleValue(dictionary[locale] ?? null, field, locale, context) : value
}

/** Repairs the stored value of a localized field in one locale. Undamaged values pass through. */
export function repairLocaleValue(
  value: unknown,
  field: Field,
  locale: string,
  context: LocaleRepairContext,
): unknown {
  // A `json` field can hold any object, so a damaged one can't be told from a valid one.
  if (field.type === 'json') return value
  if (typeof value === 'string') return repairText(value, field, locale, context)
  if (!isPlainObject(value)) return value
  // The old merge could also add the locales to a richText document that was already there.
  if (field.type === 'richText' && value.type === 'doc') {
    const entries = Object.entries(value).filter(([key]) => !isLocaleKey(key, context.locales))
    return entries.length === Object.keys(value).length ? value : Object.fromEntries(entries)
  }
  // No other field type stores an object with a locale as key.
  return locale in value ? repairLocaleValue(value[locale] ?? null, field, locale, context) : value
}

/** Repairs every locale of a `{ en, id }` dictionary. */
export function repairLocaleDictionary(
  value: unknown,
  field: Field,
  context: LocaleRepairContext,
): unknown {
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      context.locales.includes(key) ? repairLocaleValue(entry, field, key, context) : entry,
    ]),
  )
}

function repairRows(
  rows: unknown,
  field: Field & { type: 'array' | 'blocks' },
  context: LocaleRepairContext,
): unknown {
  if (!Array.isArray(rows)) return rows
  return rows.map((row: unknown): unknown => {
    if (!isPlainObject(row)) return row
    const fields =
      field.type === 'blocks'
        ? field.blocks.find((block: Block) => block.slug === row.blockType)?.fields
        : field.fields
    return fields ? repairLocalizedDoc(row, fields, context) : row
  })
}

function repairField(
  value: unknown,
  field: Field,
  context: LocaleRepairContext,
  isLocalized: boolean,
): unknown {
  if (field.type === 'group') {
    return isPlainObject(value)
      ? repairLocalizedDoc(value, field.fields, context, isLocalized)
      : value
  }
  if (isLocalized) return repairLocaleDictionary(value, field, context)
  if (field.type === 'array' || field.type === 'blocks') return repairRows(value, field, context)
  return value
}

/** Repairs a document that holds every locale, such as a version snapshot. */
export function repairLocalizedDoc(
  doc: DocumentData,
  fields: Fields,
  context: LocaleRepairContext,
  parentLocalized = false,
): DocumentData {
  const result: DocumentData = { ...doc }
  for (const [name, field] of Object.entries(flattenFields(fields))) {
    if (!(name in doc)) continue
    const isLocalized = parentLocalized || Boolean(field.localized)
    result[name] = repairField(doc[name], field, context, isLocalized)
  }
  return result
}
