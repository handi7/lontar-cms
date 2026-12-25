import type {
  FieldTransitions,
  JunctionShapeTransition,
  ListTransition,
  PolymorphicTransition,
} from './migrate-fields'

/** How a field's value changes inside the JSON documents of a `_versions` table. */
export type SnapshotChange =
  | ({ type: ListTransition['type'] } & Pick<ListTransition, 'valueType' | 'integer'>)
  | { type: PolymorphicTransition['type'] | JunctionShapeTransition['type']; target: string }

interface SnapshotUpdate {
  value: string
  where: string
}

export interface SqlDialect {
  /** Statements that stop the migration before it changes anything if a required value is missing. */
  checkRequired(transitions: FieldTransitions): string[]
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
  /** `mayHoldLocales` is set where a localized field can hold a dictionary instead of its value. */
  updateSnapshot(
    table: string,
    path: readonly string[],
    change: SnapshotChange,
    mayHoldLocales: boolean,
  ): string
}

function str(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function assumedTargetComment(target: string): string {
  return `-- Assumes existing references point to ${str(target)}, the first entry in relationTo.\n`
}

/** Drafts can hold text that isn't a number. It is cleared, since it can't be converted. */
const NUMBER_PATTERN = "'^[-+]{0,1}[0-9]+([.][0-9]+){0,1}([eE][-+]{0,1}[0-9]+){0,1}$'"

// MySQL

const my = (name: string) => `\`${name}\``

/** `updatedAt` has ON UPDATE CURRENT_TIMESTAMP, so a backfill must set it to itself. */
const KEEP_UPDATED_AT = '`updatedAt` = `updatedAt`'

const MYSQL_NUMBERS = "('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL')"
const MYSQL_SCALARS = "('STRING', 'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL')"

/** An empty text becomes an empty list, because the items of a list can't be empty. */
function mysqlTextToList(text: string): string {
  return `IF(${text} = '', JSON_ARRAY(), JSON_ARRAY(${text}))`
}

/**
 * The first entry of a list as text. The migration history doesn't say whether a JSON column held
 * a list or other JSON, so anything that isn't a list of plain values keeps its content as text.
 */
function mysqlListToText(json: string, first: string): string {
  const emptyList = `JSON_TYPE(${json}) = 'ARRAY' AND JSON_LENGTH(${json}) = 0`
  const plainList = `JSON_TYPE(${json}) = 'ARRAY' AND JSON_TYPE(${first}) IN ${MYSQL_SCALARS}`
  return `CASE WHEN JSON_TYPE(${json}) = 'NULL' OR (${emptyList}) THEN NULL WHEN ${plainList} THEN JSON_UNQUOTE(${first}) ELSE JSON_UNQUOTE(${json}) END`
}

function mysqlListValue({ type, column, valueType }: ListTransition): string {
  const col = my(column)
  if (type === 'from-list') return mysqlListToText(col, `JSON_EXTRACT(${col}, '$[0]')`)
  return valueType === 'text' ? mysqlTextToList(`CAST(${col} AS CHAR)`) : `JSON_ARRAY(${col})`
}

function mysqlPath(path: readonly string[], rest = ''): string {
  return str(`$${path.map((key) => `."${key}"`).join('')}${rest}`)
}

/** Rebuilds a JSON list in its original order. JSON_ARRAYAGG doesn't guarantee one. */
function mysqlRebuildList(value: string, item: string, columns: string, where = ''): string {
  return `(SELECT CAST(CONCAT('[', COALESCE(GROUP_CONCAT(${item} ORDER BY j.ord SEPARATOR ','), ''), ']') AS JSON) FROM JSON_TABLE(${value}, '$[*]' COLUMNS (ord FOR ORDINALITY, ${columns})) AS j${where})`
}

function mysqlListToNumber(first: string, integer: boolean): string {
  const text = `JSON_UNQUOTE(${first})`
  // Rounds halves away from zero, like the conversion of the column itself.
  const number = integer
    ? `CAST(ROUND(CAST(${text} AS DECIMAL(65, 30))) AS SIGNED)`
    : `(${text} + 0e0)`
  return `IF(${text} REGEXP ${NUMBER_PATTERN}, CAST(${number} AS JSON), CAST('null' AS JSON))`
}

function mysqlSnapshotUpdate(
  path: readonly string[],
  change: SnapshotChange,
  mayHoldLocales: boolean,
): SnapshotUpdate {
  const at = (rest = '') => `JSON_EXTRACT(\`snapshot\`, ${mysqlPath(path, rest)})`
  const typeOf = (rest = '') => `JSON_TYPE(${at(rest)})`
  switch (change.type) {
    case 'to-list':
      return {
        value:
          change.valueType === 'text'
            ? mysqlTextToList(`JSON_UNQUOTE(${at()})`)
            : `JSON_ARRAY(${at()})`,
        where: `${typeOf()} IN ${MYSQL_SCALARS}`,
      }
    case 'from-list':
      if (change.valueType === 'number') {
        return {
          value: mysqlListToNumber(at('[0]'), change.integer),
          where: `${typeOf()} = 'ARRAY'`,
        }
      }
      return {
        value: `COALESCE(CAST(JSON_QUOTE(${mysqlListToText(at(), at('[0]'))}) AS JSON), CAST('null' AS JSON))`,
        where: `${typeOf()} ${mayHoldLocales ? "= 'ARRAY'" : "<> 'NULL'"}`,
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

const MYSQL_CHECK = '`_lontar_check`'

const mysql: SqlDialect = {
  // MySQL can't roll back ALTER TABLE. Without this check, NOT NULL would only fail after the old
  // columns are gone. The CHECK constraint makes the INSERT fail while nothing has changed yet.
  checkRequired({ lists, polymorphic }) {
    const conditions = [
      ...lists
        .filter((t) => t.required)
        .map((t) => ({ table: t.table, isMissing: `${mysqlListValue(t)} IS NULL` })),
      ...polymorphic
        .filter((t) => t.required && t.type === 'from-polymorphic')
        .map((t) => ({
          table: t.table,
          isMissing: `${my(t.idColumn)} IS NULL OR NOT (${my(t.relationColumn)} <=> ${str(t.target)})`,
        })),
    ]
    if (conditions.length === 0) return []
    return [
      `DROP TABLE IF EXISTS ${MYSQL_CHECK};`,
      `CREATE TABLE ${MYSQL_CHECK} (\`missing\` int, CONSTRAINT \`_lontar_required_values_missing\` CHECK (\`missing\` = 0));`,
      ...conditions.map(
        ({ table, isMissing }) =>
          `INSERT INTO ${MYSQL_CHECK} SELECT COUNT(*) FROM ${my(table)} WHERE ${isMissing};`,
      ),
      `DROP TABLE ${MYSQL_CHECK};`,
    ]
  },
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
    const col = my(column)
    return `SELECT COUNT(*) FROM ${my(table)} WHERE JSON_EXTRACT(${col}, '$[1]') IS NOT NULL AND JSON_TYPE(JSON_EXTRACT(${col}, '$[0]')) IN ${MYSQL_SCALARS};`
  },
  countEmptyLists({ table, column }) {
    return `SELECT COUNT(*) FROM ${my(table)} WHERE JSON_EXTRACT(${my(column)}, '$[0]') IS NULL;`
  },
  countOtherTargets(table, column, target) {
    return `SELECT COUNT(*) FROM ${my(table)} WHERE ${my(column)} <> ${str(target)};`
  },
  updateSnapshot(table, path, change, mayHoldLocales) {
    const { value, where } = mysqlSnapshotUpdate(path, change, mayHoldLocales)
    // GROUP_CONCAT stops at 1024 bytes by default, which would cut long lists short.
    const hint = value.includes('GROUP_CONCAT')
      ? '/*+ SET_VAR(group_concat_max_len = 16777216) */ '
      : ''
    return `UPDATE ${hint}${my(table)} SET \`snapshot\` = JSON_SET(\`snapshot\`, ${mysqlPath(path)}, ${value}) WHERE ${where};`
  },
}

// PostgreSQL

const pg = (name: string) => `"${name}"`

/** An empty text becomes an empty list, because the items of a list can't be empty. */
function postgresTextToList(text: string): string {
  return `CASE WHEN ${text} = '' THEN '[]'::jsonb ELSE jsonb_build_array(${text}) END`
}

/** The first entry of a list as text. See `mysqlListToText` for JSON that isn't a list. */
function postgresListToText(json: string): string {
  const plainList = `jsonb_typeof(${json}) = 'array' AND jsonb_typeof(${json}->0) IN ('string', 'number')`
  return `CASE WHEN ${json} = '[]'::jsonb THEN NULL WHEN ${plainList} THEN ${json}->>0 ELSE ${json}#>>'{}' END`
}

function postgresListValue({ type, column, valueType }: ListTransition, columnType: string) {
  const col = pg(column)
  if (type === 'to-list') {
    const list =
      valueType === 'text' ? postgresTextToList(`${col}::text`) : `jsonb_build_array(${col})`
    return `CASE WHEN ${col} IS NULL THEN NULL ELSE ${list} END`
  }
  const text = postgresListToText(col)
  if (valueType === 'number') {
    return `(${text})::${columnType === 'integer' ? 'numeric::integer' : columnType}`
  }
  // No cast to varchar(n) here: an explicit one cuts long text short instead of failing.
  return text
}

function postgresListToNumber(json: string, integer: boolean): string {
  const text = `(${json}->>0)`
  const number = integer ? `round(${text}::numeric)` : `${text}::numeric`
  return `CASE WHEN ${text} ~ ${NUMBER_PATTERN} THEN to_jsonb(${number}) ELSE 'null'::jsonb END`
}

function postgresSnapshotUpdate(
  path: readonly string[],
  change: SnapshotChange,
  mayHoldLocales: boolean,
): SnapshotUpdate {
  const value = `("snapshot" #> ${postgresPath(path)})`
  switch (change.type) {
    case 'to-list':
      return {
        value:
          change.valueType === 'text'
            ? postgresTextToList(`(${value} #>> '{}')`)
            : `jsonb_build_array(${value})`,
        where: `jsonb_typeof(${value}) IN ('string', 'number')`,
      }
    case 'from-list':
      if (change.valueType === 'number') {
        return {
          value: postgresListToNumber(value, change.integer),
          where: `jsonb_typeof(${value}) = 'array'`,
        }
      }
      return {
        value: `COALESCE(to_jsonb(${postgresListToText(value)}), 'null'::jsonb)`,
        where: `jsonb_typeof(${value}) ${mayHoldLocales ? "= 'array'" : "<> 'null'"}`,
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
  // Migrations run in a transaction, so a failing NOT NULL undoes everything.
  checkRequired() {
    return []
  },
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
    return `SELECT COUNT(*) FROM ${pg(table)} WHERE ${pg(column)}->1 IS NOT NULL AND jsonb_typeof(${pg(column)}->0) IN ('string', 'number');`
  },
  countEmptyLists({ table, column }) {
    return `SELECT COUNT(*) FROM ${pg(table)} WHERE ${pg(column)}->0 IS NULL;`
  },
  countOtherTargets(table, column, target) {
    return `SELECT COUNT(*) FROM ${pg(table)} WHERE ${pg(column)} <> ${str(target)};`
  },
  updateSnapshot(table, path, change, mayHoldLocales) {
    const { value, where } = postgresSnapshotUpdate(path, change, mayHoldLocales)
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
  // A localized field has more than one path, and the first one is where its dictionary sits.
  return paths.map((path, i) =>
    dialect.updateSnapshot(table, path, change, i === 0 && paths.length > 1),
  )
}
