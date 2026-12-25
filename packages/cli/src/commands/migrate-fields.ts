import type { CollectionConfig, Config, GlobalConfig, RelationshipField } from '@lontar/core'
import { findLocaleVariantColumns } from './migrate-localization'
import {
  collectStoredFields,
  escapeRegex,
  findSnapshotTable,
  getConfiguredLocales,
  isSinglePolymorphic,
  joinStatements,
  splitStatements,
  type DrizzleSnapshot,
  type DrizzleSnapshotTable,
  type StoredField,
} from './migrate-shared'
import {
  buildSnapshotStatements,
  createDialect,
  type SnapshotChange,
  type SqlDialect,
} from './migrate-fields-sql'

/** A `text` or `number` field whose `hasMany` was switched on or off. */
export interface ListTransition {
  type: 'to-list' | 'from-list'
  table: string
  column: string
  valueType: 'text' | 'number'
  /** Whether a `number` field only accepts whole numbers. */
  integer: boolean
  required: boolean
}

/** A single relationship that became polymorphic, or stopped being so. */
export interface PolymorphicTransition {
  type: 'to-polymorphic' | 'from-polymorphic'
  table: string
  /** The single-target column, for example `owner`. */
  column: string
  idColumn: string
  relationColumn: string
  target: string
  required: boolean
  idColumnType: string
  idWasNotNull: boolean
}

/** The same change on a `hasMany` relationship, which lives in a junction table. */
export interface JunctionShapeTransition {
  type: 'junction-to-polymorphic' | 'junction-from-polymorphic'
  table: string
  target: string
}

/** The matching rewrite of the drafts and history stored in a `_versions` table. */
export interface VersionsTransition {
  table: string
  paths: string[][]
  change: SnapshotChange
}

export interface FieldTransitions {
  lists: ListTransition[]
  polymorphic: PolymorphicTransition[]
  junctions: JunctionShapeTransition[]
  versions: VersionsTransition[]
}

/** A change that has to be split by the user, because no single migration keeps the data. */
export class UnsupportedMigrationError extends Error {
  override name = 'UnsupportedMigrationError'
}

interface EntityContext {
  slug: string
  table: DrizzleSnapshotTable
  snapshot: DrizzleSnapshot
  locales: string[]
  columnNames: ReadonlySet<string>
}

const JSON_TYPE = /^jsonb?$/i
const STRING_TYPE = /^(varchar|text)/i
const NUMERIC_TYPE = /^(int|integer|double)/i

function localeSuffixes(stored: StoredField, ctx: EntityContext): string[] {
  return stored.localizedDepth !== undefined && ctx.locales.length > 0
    ? ctx.locales.map((locale) => `_${locale}`)
    : ['']
}

function isLocalized(stored: StoredField, ctx: EntityContext): boolean {
  return stored.localizedDepth !== undefined && ctx.locales.length > 0
}

/**
 * Where a field's value can sit in a version snapshot. Localized values are dictionaries, either
 * on the field or on the localized group around it, and snapshots from before localization was
 * enabled still hold the plain value.
 */
function getSnapshotPaths(stored: StoredField, ctx: EntityContext): string[][] {
  const { path, localizedDepth } = stored
  if (localizedDepth === undefined) return [path]
  const localized = ctx.locales.flatMap((locale) => {
    const onField = [...path, locale]
    if (localizedDepth === path.length) return [onField]
    return [onField, [...path.slice(0, localizedDepth), locale, ...path.slice(localizedDepth)]]
  })
  return [path, ...localized]
}

/**
 * Whether `localized` changes on a field that still has its old shape, which can't be combined
 * with a shape change. `column` is where the old shape lives and `isOldShape` checks its type.
 *
 * A name alone proves little: `author_id` can be the Indonesian `author` or an unrelated field.
 * So a removed field only counts as localized if more than one of its locales is stored, unless
 * the project has a single locale.
 */
function changesLocalized(
  column: string,
  stored: StoredField,
  ctx: EntityContext,
  isOldShape: (columnType: string) => boolean,
): boolean {
  const { columns } = ctx.table
  const existing = columns[column]
  if (isLocalized(stored, ctx)) return Boolean(existing && isOldShape(existing.type))
  if (existing) return false
  const variants = findLocaleVariantColumns(ctx.table, column, ctx.locales).filter(
    (name) => !ctx.columnNames.has(name) && isOldShape(columns[name]!.type),
  )
  return variants.length >= (ctx.locales.length === 1 ? 1 : 2)
}

function rejectCombinedChange(stored: StoredField, ctx: EntityContext, option: string): never {
  throw new UnsupportedMigrationError(
    `Field "${stored.path.join('.')}" on "${ctx.slug}" changes both "localized" and "${option}". ` +
      `One migration can't do both without losing data: change one, run migrate:create, then change the other.`,
  )
}

function getListChange(
  columnType: string,
  valueType: 'text' | 'number',
  hasMany: boolean,
): ListTransition['type'] | null {
  if (!hasMany) return JSON_TYPE.test(columnType) ? 'from-list' : null
  const isConvertible =
    NUMERIC_TYPE.test(columnType) || (valueType === 'text' && STRING_TYPE.test(columnType))
  return isConvertible ? 'to-list' : null
}

function detectLists(stored: StoredField, ctx: EntityContext): ListTransition[] {
  const { field, column } = stored
  if (field.type !== 'text' && field.type !== 'number') return []
  const { type: valueType } = field
  const hasMany = Boolean(field.hasMany)

  const isOldShape = (type: string) => getListChange(type, valueType, hasMany) !== null
  if (changesLocalized(column, stored, ctx, isOldShape)) {
    rejectCombinedChange(stored, ctx, 'hasMany')
  }

  return localeSuffixes(stored, ctx).flatMap((suffix) => {
    const name = `${column}${suffix}`
    const existing = ctx.table.columns[name]
    const type = existing && getListChange(existing.type, valueType, hasMany)
    if (!type) return []
    const required = Boolean(field.required) && !suffix
    const integer = field.type === 'number' && Boolean(field.integer)
    return [{ type, table: ctx.slug, column: name, valueType, integer, required }]
  })
}

function getTarget(field: RelationshipField): string {
  return typeof field.relationTo === 'string' ? field.relationTo : (field.relationTo[0] ?? '')
}

function detectPolymorphic(stored: StoredField, ctx: EntityContext): PolymorphicTransition[] {
  const { field, column } = stored
  if (field.type !== 'relationship' || field.hasMany) return []
  const toPolymorphic = isSinglePolymorphic(field)

  // The column that only exists while the field has its previous shape.
  const [previous, current] = toPolymorphic ? [column, `${column}__id`] : [`${column}__id`, column]
  if (ctx.table.columns[current]) return []
  if (changesLocalized(previous, stored, ctx, (type) => NUMERIC_TYPE.test(type))) {
    rejectCombinedChange(stored, ctx, 'relationTo')
  }

  return localeSuffixes(stored, ctx).flatMap((suffix) => {
    const existing = ctx.table.columns[`${previous}${suffix}`]
    if (!existing || !NUMERIC_TYPE.test(existing.type)) return []
    return [
      {
        type: toPolymorphic ? 'to-polymorphic' : 'from-polymorphic',
        table: ctx.slug,
        column: `${column}${suffix}`,
        idColumn: `${column}__id${suffix}`,
        relationColumn: `${column}__relation_to${suffix}`,
        target: getTarget(field),
        required: Boolean(field.required) && !suffix,
        idColumnType: existing.type,
        idWasNotNull: existing.notNull,
      } satisfies PolymorphicTransition,
    ]
  })
}

function detectJunction(stored: StoredField, ctx: EntityContext): JunctionShapeTransition[] {
  const { field, column } = stored
  if (field.type !== 'relationship' || !field.hasMany) return []
  const name = `${ctx.slug}_${column}`
  const columns = findSnapshotTable(ctx.snapshot, name)?.table.columns
  if (!columns) return []

  const isPolymorphic = Array.isArray(field.relationTo)
  if (isPolymorphic === Boolean(columns['relation_to'])) return []
  if (isLocalized(stored, ctx) !== Boolean(columns['_locale'])) {
    rejectCombinedChange(stored, ctx, 'relationTo')
  }
  return [
    {
      type: isPolymorphic ? 'junction-to-polymorphic' : 'junction-from-polymorphic',
      table: name,
      target: getTarget(field),
    },
  ]
}

function detectField(
  stored: StoredField,
  ctx: EntityContext,
  versionsTable: string | null,
): FieldTransitions {
  const lists = detectLists(stored, ctx)
  const polymorphic = detectPolymorphic(stored, ctx)
  const junctions = detectJunction(stored, ctx)

  const versions: VersionsTransition[] = []
  const first = lists[0] ?? polymorphic[0] ?? junctions[0]
  if (first && versionsTable) {
    const change: SnapshotChange =
      'valueType' in first
        ? { type: first.type, valueType: first.valueType, integer: first.integer }
        : { type: first.type, target: first.target }
    versions.push({ table: versionsTable, paths: getSnapshotPaths(stored, ctx), change })
  }
  return { lists, polymorphic, junctions, versions }
}

/** Finds fields whose stored shape changed between the last migration and the config. */
export function detectFieldTransitions(
  snapshot: DrizzleSnapshot,
  config: Config,
): FieldTransitions {
  const result: FieldTransitions = { lists: [], polymorphic: [], junctions: [], versions: [] }
  const entities: Array<CollectionConfig | GlobalConfig> = [
    ...(config.collections ?? []),
    ...(config.globals ?? []),
  ]

  for (const entity of entities) {
    const table = findSnapshotTable(snapshot, entity.slug)?.table
    if (!table) continue
    const storedFields = collectStoredFields(entity.fields)
    const ctx: EntityContext = {
      slug: entity.slug,
      table,
      snapshot,
      locales: getConfiguredLocales(config),
      columnNames: new Set(storedFields.map((f) => f.column)),
    }
    const versionsName = `${entity.slug}_versions`
    const hasVersions = Boolean(entity.versions && findSnapshotTable(snapshot, versionsName))
    for (const stored of storedFields) {
      const found = detectField(stored, ctx, hasVersions ? versionsName : null)
      result.lists.push(...found.lists)
      result.polymorphic.push(...found.polymorphic)
      result.junctions.push(...found.junctions)
      result.versions.push(...found.versions)
    }
  }
  return result
}

export function hasFieldTransitions(transitions: FieldTransitions): boolean {
  const { lists, polymorphic, junctions } = transitions
  return lists.length + polymorphic.length + junctions.length > 0
}

/**
 * Renames relationship id columns in the snapshot drizzle-kit compares against. Without it,
 * drizzle-kit sees one column vanish and two appear and asks whether that is a rename. All other
 * differences stay, because drizzle-kit writes no migration file when it finds none.
 */
export function patchSnapshotForFieldTransitions(
  snapshot: DrizzleSnapshot,
  transitions: FieldTransitions,
): void {
  const gainsRelationColumn = new Set(
    transitions.polymorphic.filter((t) => t.type === 'to-polymorphic').map((t) => t.table),
  )
  for (const trans of transitions.polymorphic) {
    const columns = findSnapshotTable(snapshot, trans.table)?.table.columns
    if (!columns) continue
    const [from, to] =
      trans.type === 'to-polymorphic'
        ? [trans.column, trans.idColumn]
        : [trans.idColumn, trans.column]
    const existing = columns[from]
    if (!existing) continue
    // The generated SQL drops NOT NULL when converting back, so drizzle-kit has to restore it.
    const notNull = trans.type === 'to-polymorphic' && existing.notNull
    columns[to] = { ...existing, name: to, notNull }
    delete columns[from]
    // One field gaining `__relation_to` while another loses it would look like a rename too.
    if (trans.type === 'from-polymorphic' && gainsRelationColumn.has(trans.table)) {
      delete columns[trans.relationColumn]
    }
  }
}

function columnStatementPattern(table: string, column: string, action: string, rest = ''): RegExp {
  const name = (value: string) => `[\`"]${escapeRegex(value)}[\`"]`
  return new RegExp(
    `^ALTER\\s+TABLE\\s+${name(table)}\\s+${action}\\s+${name(column)}\\s*${rest}`,
    'i',
  )
}

function takeStatement(statements: string[], pattern: RegExp): string | undefined {
  const idx = statements.findIndex((s) => pattern.test(s))
  return idx === -1 ? undefined : statements.splice(idx, 1)[0]
}

function applyList(
  statements: string[],
  trans: ListTransition,
  index: number,
  dialect: SqlDialect,
): void {
  const { action, rest } = dialect.typeChange
  const pattern = columnStatementPattern(trans.table, trans.column, action, rest)
  const at = statements.findIndex((s) => pattern.test(s))
  const original = statements[at]
  if (original === undefined) return
  const columnType = dialect.parseChangedType(original)
  statements.splice(at, 1, ...dialect.changeListType(trans, columnType, original, index))
}

function applyPolymorphic(
  statements: string[],
  trans: PolymorphicTransition,
  dialect: SqlDialect,
): string[] {
  const pattern = columnStatementPattern(
    trans.table,
    trans.relationColumn,
    '(?:ADD|DROP)(?:\\s+COLUMN)?',
  )
  const original = takeStatement(statements, pattern)
  return trans.type === 'to-polymorphic'
    ? dialect.toPolymorphic(trans, /NOT\s+NULL/i.test(original ?? ''))
    : dialect.fromPolymorphic(trans)
}

function applyJunction(
  statements: string[],
  trans: JunctionShapeTransition,
  dialect: SqlDialect,
): string[] {
  if (trans.type === 'junction-from-polymorphic') return [dialect.deleteOtherTargets(trans)]
  takeStatement(
    statements,
    columnStatementPattern(trans.table, 'relation_to', 'ADD(?:\\s+COLUMN)?'),
  )
  return dialect.addJunctionTarget(trans)
}

/**
 * Rewrites the SQL from drizzle-kit so existing values survive. Conversions that work on whole
 * tables run first: MySQL recreates a junction's unique constraint before it drops the column,
 * so rows that would collide have to be gone by then.
 */
export function applyFieldMigrationStatements(
  sql: string,
  transitions: FieldTransitions,
  dialectName?: string,
): { sql: string; applied: boolean } {
  if (!hasFieldTransitions(transitions)) return { sql, applied: false }

  const dialect = createDialect(dialectName)
  const statements = splitStatements(sql)
  transitions.lists.forEach((t, i) => applyList(statements, t, i, dialect))
  const leading: string[] = []
  for (const t of transitions.polymorphic) leading.push(...applyPolymorphic(statements, t, dialect))
  for (const t of transitions.junctions) leading.push(...applyJunction(statements, t, dialect))

  const versions = transitions.versions.flatMap((t) =>
    buildSnapshotStatements(dialect, t.table, t.paths, t.change),
  )
  const checks = dialect.checkRequired(transitions)
  return { sql: joinStatements([...checks, ...leading, ...statements, ...versions]), applied: true }
}

function listWarnings(trans: ListTransition, dialect: SqlDialect): string[] {
  if (trans.type !== 'from-list') return []
  const name = `${trans.table}.${trans.column}`
  const warnings = [
    `Migration turns the list in "${name}" into a single value and keeps only the first entry. ` +
      `Other JSON content is kept as text. Rows that lose entries: ${dialect.countLongLists(trans)}`,
  ]
  if (trans.required) {
    warnings.push(
      `"${name}" is required, so the migration fails if a list is empty. ` +
        `Rows to fix first: ${dialect.countEmptyLists(trans)}`,
    )
  }
  return warnings
}

function assumedTargetWarning(field: string, target: string): string {
  return (
    `Migration makes "${field}" polymorphic and assumes existing references point to "${target}", ` +
    `the first entry in relationTo. If they pointed to another collection, edit the SQL before applying it.`
  )
}

function polymorphicWarning(trans: PolymorphicTransition, dialect: SqlDialect): string {
  const name = `${trans.table}.${trans.column}`
  if (trans.type === 'to-polymorphic') return assumedTargetWarning(name, trans.target)
  const count = dialect.countOtherTargets(trans.table, trans.relationColumn, trans.target)
  const effect = trans.required
    ? 'It is required, so the migration fails if other references exist'
    : 'Other references are cleared'
  return `Migration keeps only references to "${trans.target}" in "${name}". ${effect}: ${count}`
}

function junctionWarning(trans: JunctionShapeTransition, dialect: SqlDialect): string {
  if (trans.type === 'junction-to-polymorphic') {
    return assumedTargetWarning(trans.table, trans.target)
  }
  const count = dialect.countOtherTargets(trans.table, 'relation_to', trans.target)
  return `Migration keeps only references to "${trans.target}" in "${trans.table}". Rows that will be deleted: ${count}`
}

export function inspectFieldTransitions(
  transitions: FieldTransitions,
  dialectName?: string,
): string[] {
  const dialect = createDialect(dialectName)
  return [
    ...transitions.lists.flatMap((t) => listWarnings(t, dialect)),
    ...transitions.polymorphic.map((t) => polymorphicWarning(t, dialect)),
    ...transitions.junctions.map((t) => junctionWarning(t, dialect)),
  ]
}
