import type {
  JunctionShapeTransition,
  ListTransition,
  PolymorphicTransition,
} from './migrate-fields'

/** How a field's value changes inside the JSON documents of a `_versions` table. */
export type SnapshotChange =
  | { type: ListTransition['type']; valueType: 'text' | 'number' }
  | { type: PolymorphicTransition['type'] | JunctionShapeTransition['type']; target: string }

interface SnapshotUpdate {
  value: string
  where: string
}

export interface SqlDialect {
  /** Regex parts around the column name in drizzle-kit's statement for a new column type. */
  typeChange: { action: string; rest: string }
  parseChangedType(statement: string): string
  changeListType(
    trans: ListTransition,
    columnType: string,
    original: string,
    index: number,
  ): string[]
  toPolymorphic(trans: PolymorphicTransition, notNull: boolean): string[]
  fromPolymorphic(trans: PolymorphicTransition): string[]
  addJunctionTarget(trans: JunctionShapeTransition): string[]
  deleteOtherTargets(trans: JunctionShapeTransition): string
  countLongLists(trans: ListTransition): string
  countEmptyLists(trans: ListTransition): string
  countOtherTargets(table: string, column: string, target: string): string
  updateSnapshot(table: string, path: readonly string[], change: SnapshotChange): string
}

function str(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function assumedTargetComment(target: string): string {
  return `-- Assumes existing references point to ${str(target)}, the first entry in relationTo.\n`
}

// MySQL

const my = (name: string) => `\`${name}\``

/** `updatedAt` has ON UPDATE CURRENT_TIMESTAMP, so a backfill must set it to itself. */
const KEEP_UPDATED_AT = '`updatedAt` = `updatedAt`'

function mysqlListValue({ type, column, valueType }: ListTransition): string {
  const col = my(column)
  if (type === 'to-list') {
    return `JSON_ARRAY(${valueType === 'text' ? `CAST(${col} AS CHAR)` : col})`
  }
  // A JSON column that held something other than a list keeps its content as text.
  return `IF(JSON_TYPE(${col}) = 'NULL', NULL, JSON_UNQUOTE(IF(JSON_TYPE(${col}) = 'ARRAY', JSON_EXTRACT(${col}, '$[0]'), ${col})))`
}

function mysqlPath(path: readonly string[], rest = ''): string {
  return str(`$${path.map((key) => `."${key}"`).join('')}${rest}`)
}

const MYSQL_NUMBERS = "('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL')"
const MYSQL_SCALARS = "('STRING', 'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL')"

/** Rebuilds a JSON list in its original order. JSON_ARRAYAGG doesn't guarantee one. */
function mysqlRebuildList(value: string, item: string, columns: string, where = ''): string {
  return `(SELECT CAST(CONCAT('[', COALESCE(GROUP_CONCAT(${item} ORDER BY j.ord SEPARATOR ','), ''), ']') AS JSON) FROM JSON_TABLE(${value}, '$[*]' COLUMNS (ord FOR ORDINALITY, ${columns})) AS j${where})`
}

function mysqlSnapshotUpdate(path: readonly string[], change: SnapshotChange): SnapshotUpdate {
  const at = (rest = '') => `JSON_EXTRACT(\`snapshot\`, ${mysqlPath(path, rest)})`
  const typeOf = (rest = '') => `JSON_TYPE(${at(rest)})`
  switch (change.type) {
    case 'to-list':
      return {
        value: `JSON_ARRAY(${change.valueType === 'text' ? `JSON_UNQUOTE(${at()})` : at()})`,
        where: `${typeOf()} IN ${MYSQL_SCALARS}`,
      }
    case 'from-list':
      return {
        value: `COALESCE(${at('[0]')}, CAST('null' AS JSON))`,
        where: `${typeOf()} = 'ARRAY'`,
      }
    case 'to-polymorphic':
      return {
        value: `JSON_OBJECT('relationTo', ${str(change.target)}, 'value', ${at()})`,
        where: `${typeOf()} IN ${MYSQL_NUMBERS}`,
      }
    case 'from-polymorphic':
      return {
        value: `IF(JSON_UNQUOTE(${at('."relationTo"')}) = ${str(change.target)}, ${at('."value"')}, CAST('null' AS JSON))`,
        where: `${typeOf('."relationTo"')} = 'STRING'`,
      }
    case 'junction-to-polymorphic':
      return {
        value: mysqlRebuildList(
          at(),
          `JSON_OBJECT('relationTo', ${str(change.target)}, 'value', j.val)`,
          "val JSON PATH '$'",
        ),
        where: `${typeOf()} = 'ARRAY' AND ${typeOf('[0]')} IN ${MYSQL_NUMBERS}`,
      }
    case 'junction-from-polymorphic':
      return {
        value: mysqlRebuildList(
          at(),
          'j.val',
          `rel VARCHAR(255) PATH '$.relationTo', val JSON PATH '$.value'`,
          ` WHERE j.rel = ${str(change.target)}`,
        ),
        where: `${typeOf()} = 'ARRAY' AND ${typeOf('[0]')} = 'OBJECT'`,
      }
  }
}

const mysql: SqlDialect = {
  typeChange: { action: 'MODIFY\\s+COLUMN', rest: '' },
  parseChangedType(statement) {
    return /MODIFY\s+COLUMN\s+`[^`]+`\s+(.+?)(?:\s+NOT\s+NULL|\s+DEFAULT|;|$)/i.exec(statement)![1]!
  },
  // MySQL can't convert the values while changing the type, so they move through a new column.
  // The original statement runs last and applies NOT NULL and the default.
  changeListType(trans, columnType, original, index) {
    const table = my(trans.table)
    const col = my(trans.column)
    const temp = my(`_lontar_tmp_${index}`)
    return [
      `ALTER TABLE ${table} ADD ${temp} ${columnType};`,
      `UPDATE ${table} SET ${temp} = ${mysqlListValue(trans)}, ${KEEP_UPDATED_AT} WHERE ${col} IS NOT NULL;`,
      `ALTER TABLE ${table} DROP COLUMN ${col};`,
      `ALTER TABLE ${table} RENAME COLUMN ${temp} TO ${col};`,
      original,
    ]
  },
  toPolymorphic(trans, notNull) {
    const table = my(trans.table)
    const rel = my(trans.relationColumn)
    const id = my(trans.idColumn)
    return [
      `ALTER TABLE ${table} RENAME COLUMN ${my(trans.column)} TO ${id};`,
      `ALTER TABLE ${table} ADD ${rel} varchar(255);`,
      `${assumedTargetComment(trans.target)}UPDATE ${table} SET ${rel} = ${str(trans.target)}, ${KEEP_UPDATED_AT} WHERE ${id} IS NOT NULL;`,
      ...(notNull ? [`ALTER TABLE ${table} MODIFY COLUMN ${rel} varchar(255) NOT NULL;`] : []),
    ]
  },
  fromPolymorphic(trans) {
    const table = my(trans.table)
    const rel = my(trans.relationColumn)
    const col = my(trans.column)
    return [
      `ALTER TABLE ${table} RENAME COLUMN ${my(trans.idColumn)} TO ${col};`,
      ...(trans.idWasNotNull
        ? [`ALTER TABLE ${table} MODIFY COLUMN ${col} ${trans.idColumnType} NULL;`]
        : []),
      `UPDATE ${table} SET ${col} = NULL, ${KEEP_UPDATED_AT} WHERE ${rel} <> ${str(trans.target)};`,
      `ALTER TABLE ${table} DROP COLUMN ${rel};`,
    ]
  },
  addJunctionTarget({ table, target }) {
    return [
      `ALTER TABLE ${my(table)} ADD \`relation_to\` varchar(255);`,
      `${assumedTargetComment(target)}UPDATE ${my(table)} SET \`relation_to\` = ${str(target)};`,
      `ALTER TABLE ${my(table)} MODIFY COLUMN \`relation_to\` varchar(255) NOT NULL;`,
    ]
  },
  deleteOtherTargets({ table, target }) {
    return `DELETE FROM ${my(table)} WHERE \`relation_to\` <> ${str(target)};`
  },
  countLongLists({ table, column }) {
    return `SELECT COUNT(*) FROM ${my(table)} WHERE JSON_EXTRACT(${my(column)}, '$[1]') IS NOT NULL;`
  },
  countEmptyLists({ table, column }) {
    return `SELECT COUNT(*) FROM ${my(table)} WHERE JSON_EXTRACT(${my(column)}, '$[0]') IS NULL;`
  },
  countOtherTargets(table, column, target) {
    return `SELECT COUNT(*) FROM ${my(table)} WHERE ${my(column)} <> ${str(target)};`
  },
  updateSnapshot(table, path, change) {
    const { value, where } = mysqlSnapshotUpdate(path, change)
    // GROUP_CONCAT stops at 1024 bytes by default, which would cut long lists short.
    const hint = value.includes('GROUP_CONCAT')
      ? '/*+ SET_VAR(group_concat_max_len = 16777216) */ '
      : ''
    return `UPDATE ${hint}${my(table)} SET \`snapshot\` = JSON_SET(\`snapshot\`, ${mysqlPath(path)}, ${value}) WHERE ${where};`
  },
}

// PostgreSQL

const pg = (name: string) => `"${name}"`

function postgresListValue({ type, column, valueType }: ListTransition, columnType: string) {
  const col = pg(column)
  if (type === 'to-list') {
    const value = valueType === 'text' ? `${col}::text` : col
    return `CASE WHEN ${col} IS NULL THEN NULL ELSE jsonb_build_array(${value}) END`
  }
  // A JSON column that held something other than a list keeps its content as text.
  const first = `CASE WHEN jsonb_typeof(${col}) = 'array' THEN ${col}->>0 ELSE ${col}#>>'{}' END`
  if (valueType === 'number') {
    return `(${first})::${columnType === 'integer' ? 'numeric::integer' : columnType}`
  }
  // No cast to varchar(n) here: an explicit one cuts long text short instead of failing.
  return first
}

function postgresSnapshotUpdate(path: readonly string[], change: SnapshotChange): SnapshotUpdate {
  const value = `("snapshot" #> ${postgresPath(path)})`
  switch (change.type) {
    case 'to-list':
      return {
        value: `jsonb_build_array(${change.valueType === 'text' ? `${value} #>> '{}'` : value})`,
        where: `jsonb_typeof(${value}) IN ('string', 'number')`,
      }
    case 'from-list':
      return {
        value: `COALESCE(${value}->0, 'null'::jsonb)`,
        where: `jsonb_typeof(${value}) = 'array'`,
      }
    case 'to-polymorphic':
      return {
        value: `jsonb_build_object('relationTo', ${str(change.target)}, 'value', ${value})`,
        where: `jsonb_typeof(${value}) = 'number'`,
      }
    case 'from-polymorphic':
      return {
        value: `CASE WHEN ${value}->>'relationTo' = ${str(change.target)} THEN COALESCE(${value}->'value', 'null'::jsonb) ELSE 'null'::jsonb END`,
        where: `jsonb_typeof(${value}->'relationTo') = 'string'`,
      }
    case 'junction-to-polymorphic':
      return {
        value: `(SELECT jsonb_agg(jsonb_build_object('relationTo', ${str(change.target)}, 'value', j.val) ORDER BY j.ord) FROM jsonb_array_elements(${value}) WITH ORDINALITY AS j(val, ord))`,
        where: `jsonb_typeof(${value}) = 'array' AND jsonb_typeof(${value}->0) = 'number'`,
      }
    case 'junction-from-polymorphic':
      return {
        value: `(SELECT COALESCE(jsonb_agg(j.val->'value' ORDER BY j.ord), '[]'::jsonb) FROM jsonb_array_elements(${value}) WITH ORDINALITY AS j(val, ord) WHERE j.val->>'relationTo' = ${str(change.target)})`,
        where: `jsonb_typeof(${value}) = 'array' AND jsonb_typeof(${value}->0) = 'object'`,
      }
  }
}

function postgresPath(path: readonly string[]): string {
  return `ARRAY[${path.map(str).join(', ')}]`
}

const postgres: SqlDialect = {
  typeChange: { action: 'ALTER\\s+COLUMN', rest: 'SET\\s+DATA\\s+TYPE' },
  parseChangedType(statement) {
    return /SET\s+DATA\s+TYPE\s+(.+?);?$/i.exec(statement)![1]!
  },
  changeListType(trans, columnType) {
    const column = `ALTER TABLE ${pg(trans.table)} ALTER COLUMN ${pg(trans.column)}`
    return [
      // The old default can't be converted. drizzle-kit sets the new one right after.
      `${column} DROP DEFAULT;`,
      `${column} SET DATA TYPE ${columnType} USING ${postgresListValue(trans, columnType)};`,
    ]
  },
  toPolymorphic(trans, notNull) {
    const table = pg(trans.table)
    const rel = pg(trans.relationColumn)
    const id = pg(trans.idColumn)
    return [
      `ALTER TABLE ${table} RENAME COLUMN ${pg(trans.column)} TO ${id};`,
      `ALTER TABLE ${table} ADD COLUMN ${rel} varchar(255);`,
      `${assumedTargetComment(trans.target)}UPDATE ${table} SET ${rel} = ${str(trans.target)} WHERE ${id} IS NOT NULL;`,
      ...(notNull ? [`ALTER TABLE ${table} ALTER COLUMN ${rel} SET NOT NULL;`] : []),
    ]
  },
  fromPolymorphic(trans) {
    const table = pg(trans.table)
    const rel = pg(trans.relationColumn)
    const col = pg(trans.column)
    return [
      `ALTER TABLE ${table} RENAME COLUMN ${pg(trans.idColumn)} TO ${col};`,
      ...(trans.idWasNotNull ? [`ALTER TABLE ${table} ALTER COLUMN ${col} DROP NOT NULL;`] : []),
      `UPDATE ${table} SET ${col} = NULL WHERE ${rel} <> ${str(trans.target)};`,
      `ALTER TABLE ${table} DROP COLUMN ${rel};`,
    ]
  },
  addJunctionTarget({ table, target }) {
    return [
      `ALTER TABLE ${pg(table)} ADD COLUMN "relation_to" varchar(255);`,
      `${assumedTargetComment(target)}UPDATE ${pg(table)} SET "relation_to" = ${str(target)};`,
      `ALTER TABLE ${pg(table)} ALTER COLUMN "relation_to" SET NOT NULL;`,
    ]
  },
  deleteOtherTargets({ table, target }) {
    return `DELETE FROM ${pg(table)} WHERE "relation_to" <> ${str(target)};`
  },
  countLongLists({ table, column }) {
    return `SELECT COUNT(*) FROM ${pg(table)} WHERE ${pg(column)}->1 IS NOT NULL;`
  },
  countEmptyLists({ table, column }) {
    return `SELECT COUNT(*) FROM ${pg(table)} WHERE ${pg(column)}->0 IS NULL;`
  },
  countOtherTargets(table, column, target) {
    return `SELECT COUNT(*) FROM ${pg(table)} WHERE ${pg(column)} <> ${str(target)};`
  },
  updateSnapshot(table, path, change) {
    const { value, where } = postgresSnapshotUpdate(path, change)
    return `UPDATE ${pg(table)} SET "snapshot" = jsonb_set("snapshot", ${postgresPath(path)}, ${value}) WHERE ${where};`
  },
}

export function createDialect(name?: string): SqlDialect {
  return name === 'postgresql' ? postgres : mysql
}

export function buildSnapshotStatements(
  dialect: SqlDialect,
  table: string,
  paths: readonly string[][],
  change: SnapshotChange,
): string[] {
  return paths.map((path) => dialect.updateSnapshot(table, path, change))
}
