import fs from 'node:fs'
import path from 'node:path'
import {
  flattenFields as flattenLayouts,
  isPolymorphicRelationship,
  type Config,
  type Field,
  type Fields,
} from '@lontar/core'

export interface DrizzleSnapshotColumn {
  name: string
  type: string
  primaryKey: boolean
  notNull: boolean
  autoincrement?: boolean
  default?: unknown
}

export interface DrizzleSnapshotIndex {
  name: string
  columns: string[]
  isUnique: boolean
}

export interface DrizzleSnapshotTable {
  name: string
  columns: Record<string, DrizzleSnapshotColumn>
  indexes?: Record<string, DrizzleSnapshotIndex>
  foreignKeys?: Record<string, unknown>
  compositePrimaryKeys?: Record<string, unknown>
  uniqueConstraints?: Record<string, unknown>
}

export interface DrizzleSnapshot {
  version: string
  dialect: string
  id: string
  prevId: string
  tables: Record<string, DrizzleSnapshotTable>
}

export interface FlattenedFieldInfo {
  name: string
  field: {
    type: string
    localized?: boolean
    required?: boolean
    hasMany?: boolean
    relationTo?: string | string[]
  }
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A stored field, before it is expanded into columns. Layout and join fields never appear. */
export interface StoredField {
  /** Column name without sub-column or locale suffixes, for example `seo__keywords`. */
  column: string
  /** Where the value sits in a document, for example `['seo', 'keywords']`. */
  path: string[]
  /** Length of the path up to the field or group that is marked `localized`, if any. */
  localizedDepth?: number
  field: Field
}

export function collectStoredFields(
  fields: Record<string, unknown>,
  parent: Pick<StoredField, 'column' | 'path' | 'localizedDepth'> = { column: '', path: [] },
): StoredField[] {
  const result: StoredField[] = []
  for (const [name, field] of Object.entries(flattenLayouts(fields as Fields))) {
    if (field.type === 'join') continue
    const path = [...parent.path, name]
    const entry = {
      column: parent.column ? `${parent.column}__${name}` : name,
      path,
      localizedDepth: parent.localizedDepth ?? (field.localized ? path.length : undefined),
    }
    if (field.type === 'group') {
      result.push(...collectStoredFields(field.fields, entry))
    } else {
      result.push({ ...entry, field })
    }
  }
  return result
}

export function isSinglePolymorphic(field: Field): boolean {
  return field.type === 'relationship' && !field.hasMany && isPolymorphicRelationship(field)
}

/** The columns a field is split into, mirroring `flattenGroupFields` in the adapters. */
function getSubColumns(field: Field): string[] {
  if (field.type === 'point') return ['__lng', '__lat']
  if (isSinglePolymorphic(field)) return ['__relation_to', '__id']
  return ['']
}

export function flattenFields(fields: Record<string, unknown>): FlattenedFieldInfo[] {
  return collectStoredFields(fields).flatMap(({ column, field, localizedDepth }) =>
    getSubColumns(field).map((suffix) => ({
      name: `${column}${suffix}`,
      field: {
        type: field.type,
        localized: localizedDepth !== undefined,
        required: Boolean(field.required),
        hasMany: 'hasMany' in field && Boolean(field.hasMany),
        relationTo: 'relationTo' in field ? (field.relationTo as string | string[]) : undefined,
      },
    })),
  )
}

export function getConfiguredLocales(config: Config): string[] {
  return config.localization?.locales.map((l) => (typeof l === 'string' ? l : l.code)) ?? []
}

const STATEMENT_BREAKPOINT = '--> statement-breakpoint'

export function splitStatements(sql: string): string[] {
  return sql
    .split(STATEMENT_BREAKPOINT)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function joinStatements(statements: readonly string[]): string {
  return `${statements.join(`\n${STATEMENT_BREAKPOINT}\n`)}\n`
}

export function findSnapshotTable(
  snapshot: DrizzleSnapshot,
  tableName: string,
): { key: string; table: DrizzleSnapshotTable } | undefined {
  const table = snapshot.tables[tableName]
  if (table) {
    return { key: tableName, table }
  }
  const pgKey = `public.${tableName}`
  const pgTable = snapshot.tables[pgKey]
  if (pgTable) {
    return { key: pgKey, table: pgTable }
  }
  const stripped = tableName.replace(/^public\./, '')
  const strippedTable = snapshot.tables[stripped]
  if (strippedTable) {
    return { key: stripped, table: strippedTable }
  }
  return undefined
}

export function getLatestSnapshotPath(migrationsDir: string): string | null {
  const journalPath = path.join(migrationsDir, 'meta', '_journal.json')
  if (!fs.existsSync(journalPath)) return null

  try {
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf-8')) as {
      entries?: Array<{ idx: number; tag: string }>
    }
    if (!journal.entries || journal.entries.length === 0) return null

    const lastEntry = journal.entries[journal.entries.length - 1]
    if (!lastEntry) return null

    const paddedIdx = String(lastEntry.idx).padStart(4, '0')
    const snapPath = path.join(migrationsDir, 'meta', `${paddedIdx}_snapshot.json`)
    return fs.existsSync(snapPath) ? snapPath : null
  } catch {
    return null
  }
}

export function insertTableStatements(
  statements: string[],
  tableName: string,
  newStatements: string[],
): string[] {
  if (newStatements.length === 0) return statements

  const dropPattern = new RegExp(
    `ALTER\\s+TABLE\\s+[\`"]?(?:public\\.)?${escapeRegex(tableName)}[\`"]?\\s+DROP\\s+(?:INDEX|CONSTRAINT)`,
    'i',
  )
  const addPattern = new RegExp(
    `ALTER\\s+TABLE\\s+[\`"]?(?:public\\.)?${escapeRegex(tableName)}[\`"]?\\s+ADD`,
    'i',
  )
  const anyTablePattern = new RegExp(
    `ALTER\\s+TABLE\\s+[\`"]?(?:public\\.)?${escapeRegex(tableName)}[\`"]?`,
    'i',
  )

  let lastDropIdx = -1
  for (let i = 0; i < statements.length; i++) {
    if (dropPattern.test(statements[i]!)) {
      lastDropIdx = i
    }
  }

  if (lastDropIdx !== -1) {
    return [
      ...statements.slice(0, lastDropIdx + 1),
      ...newStatements,
      ...statements.slice(lastDropIdx + 1),
    ]
  }

  const firstAddIdx = statements.findIndex((s) => addPattern.test(s))
  if (firstAddIdx !== -1) {
    return [...statements.slice(0, firstAddIdx), ...newStatements, ...statements.slice(firstAddIdx)]
  }

  const firstTableIdx = statements.findIndex((s) => anyTablePattern.test(s))
  if (firstTableIdx !== -1) {
    return [
      ...statements.slice(0, firstTableIdx),
      ...newStatements,
      ...statements.slice(firstTableIdx),
    ]
  }

  return [...newStatements, ...statements]
}
