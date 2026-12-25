import type { CollectionConfig, Config, GlobalConfig } from './types'

/*
 * Names of the generated types and of the schemas in the OpenAPI document. Both come from here,
 * so `Post` means the same in lontar-types.ts and in openapi.json (ADR 0034 §3).
 */

const UNCOUNTABLE_WORDS = new Set(['media', 'news', 'series', 'species'])

function isPluralSuffix(lower: string): boolean {
  return (
    lower.endsWith('sses') ||
    lower.endsWith('shes') ||
    lower.endsWith('ches') ||
    lower.endsWith('xes') ||
    lower.endsWith('zes')
  )
}

function isImmutableEnding(lower: string): boolean {
  return UNCOUNTABLE_WORDS.has(lower) || lower.endsWith('us') || lower.endsWith('is')
}

export function singularize(word: string): string {
  const lower = word.toLowerCase()
  if (isImmutableEnding(lower)) {
    return word
  }
  if (lower.endsWith('ies') && lower.length > 4) {
    return word.slice(0, -3) + 'y'
  }
  if (isPluralSuffix(lower)) {
    return word.slice(0, -2)
  }
  if (lower.endsWith('s') && !lower.endsWith('ss')) {
    return word.slice(0, -1)
  }
  return word
}

export function toPascalCase(str: string): string {
  const parts = str.split(/[^a-zA-Z0-9]+/).filter(Boolean)
  if (parts.length === 0) return 'Document'
  return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
}

export function resolveCollectionInterfaceName(col: CollectionConfig): string {
  if (col.labels?.singular) {
    return toPascalCase(col.labels.singular)
  }
  return toPascalCase(singularize(col.slug))
}

export function resolveGlobalInterfaceName(glob: GlobalConfig): string {
  if (glob.label) {
    return toPascalCase(glob.label)
  }
  return toPascalCase(glob.slug)
}

/** Names the generated types file uses for itself, so no collection can take them. */
const RESERVED_TYPE_NAMES = [
  'Config',
  'LontarCollections',
  'LontarCollectionsAll',
  'LontarCollectionsInput',
  'LontarGlobals',
  'LontarGlobalsAll',
  'LontarLocaleExtension',
  'Locale',
  'UserRole',
  'UserRoleExtension',
]

/** Returns `name`, with `suffix` added until it is free, and marks it as used. */
export function claimName(name: string, suffix: string, usedNames: Set<string>): string {
  let unique = name
  while (usedNames.has(unique)) unique = `${unique}${suffix}`
  usedNames.add(unique)
  return unique
}

export interface TypeNames {
  /** Collection slug to type name. */
  collections: Map<string, string>
  /** Global slug to type name. */
  globals: Map<string, string>
  /** Every name that is taken. */
  used: Set<string>
}

export function resolveTypeNames(config: Pick<Config, 'collections' | 'globals'>): TypeNames {
  const used = new Set(RESERVED_TYPE_NAMES)
  const collections = new Map(
    (config.collections ?? []).map((col) => [
      col.slug,
      claimName(resolveCollectionInterfaceName(col), 'Doc', used),
    ]),
  )
  const globals = new Map(
    (config.globals ?? []).map((glob) => [
      glob.slug,
      claimName(resolveGlobalInterfaceName(glob), 'Global', used),
    ]),
  )
  return { collections, globals, used }
}
