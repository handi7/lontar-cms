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

function isLocaleDictionary(
  value: unknown,
  locale: string,
  locales: readonly string[],
): value is LocaleDictionary {
  return (
    isPlainObject(value) &&
    locale in value &&
    Object.keys(value).every((key) => locales.includes(key))
  )
}

/**
 * PostgreSQL stored the dictionary in a text column as compact JSON. Only the exact text that the
 * old code produced counts, so JSON that an editor typed is left alone.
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
  if (!isLocaleDictionary(parsed, locale, locales)) return null
  const keys = locales.filter((code) => code in parsed)
  const isExact =
    keys.length > 1 &&
    JSON.stringify(parsed, keys) === value &&
    Object.values(parsed).every((entry) => entry === null || typeof entry === 'string')
  return isExact ? parsed : null
}

function repairText(
  value: string,
  field: Field,
  locale: string,
  locales: readonly string[],
): unknown {
  // MySQL stored the dictionary as this text, so the content itself is gone.
  if (value === '[object Object]') return null
  if (!TEXT_TYPES.has(field.type)) return value
  const dictionary = parseTextDictionary(value, locale, locales)
  return dictionary ? repairLocaleValue(dictionary[locale] ?? null, field, locale, locales) : value
}

/** Repairs the stored value of a localized field in one locale. Undamaged values pass through. */
export function repairLocaleValue(
  value: unknown,
  field: Field,
  locale: string,
  locales: readonly string[],
): unknown {
  // A `json` field can hold any object, so a damaged one can't be told from a valid one.
  if (field.type === 'json') return value
  if (typeof value === 'string') return repairText(value, field, locale, locales)
  if (isLocaleDictionary(value, locale, locales)) {
    return repairLocaleValue(value[locale] ?? null, field, locale, locales)
  }
  if (field.type === 'richText' && isPlainObject(value) && locales.some((code) => code in value)) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !locales.includes(key)))
  }
  return value
}

/** Repairs every locale of a `{ en, id }` dictionary. */
export function repairLocaleDictionary(
  value: unknown,
  field: Field,
  locales: readonly string[],
): unknown {
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      locales.includes(key) ? repairLocaleValue(entry, field, key, locales) : entry,
    ]),
  )
}

function repairRows(
  rows: unknown,
  field: Field & { type: 'array' | 'blocks' },
  locales: readonly string[],
): unknown {
  if (!Array.isArray(rows)) return rows
  return rows.map((row: unknown): unknown => {
    if (!isPlainObject(row)) return row
    const fields =
      field.type === 'blocks'
        ? field.blocks.find((block: Block) => block.slug === row.blockType)?.fields
        : field.fields
    return fields ? repairLocalizedDoc(row, fields, locales) : row
  })
}

function repairField(
  value: unknown,
  field: Field,
  locales: readonly string[],
  isLocalized: boolean,
): unknown {
  if (field.type === 'group') {
    return isPlainObject(value)
      ? repairLocalizedDoc(value, field.fields, locales, isLocalized)
      : value
  }
  if (isLocalized) return repairLocaleDictionary(value, field, locales)
  if (field.type === 'array' || field.type === 'blocks') return repairRows(value, field, locales)
  return value
}

/** Repairs a document that holds every locale, such as a version snapshot. */
export function repairLocalizedDoc(
  doc: DocumentData,
  fields: Fields,
  locales: readonly string[],
  parentLocalized = false,
): DocumentData {
  const result: DocumentData = { ...doc }
  for (const [name, field] of Object.entries(flattenFields(fields))) {
    if (!(name in doc)) continue
    const isLocalized = parentLocalized || Boolean(field.localized)
    result[name] = repairField(doc[name], field, locales, isLocalized)
  }
  return result
}
