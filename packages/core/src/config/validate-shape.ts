import type { Block, Field, Tab } from '../fields/types'
import { at, atItem, issue, type ConfigIssue } from './issues'

/**
 * Every field type. A record instead of a list, so that adding a type without adding it here is
 * a type error.
 */
const FIELD_TYPES: Record<Field['type'], true> = {
  text: true,
  number: true,
  textarea: true,
  code: true,
  email: true,
  slug: true,
  checkbox: true,
  select: true,
  radio: true,
  date: true,
  richText: true,
  relationship: true,
  upload: true,
  group: true,
  array: true,
  blocks: true,
  json: true,
  point: true,
  tabs: true,
  row: true,
  collapsible: true,
  join: true,
}

interface NestedFields {
  path: string
  fields: Record<string, Field>
}

/** The sets of fields declared directly inside a field, each with its config path. */
export function nestedFields(path: string, field: Field): NestedFields[] {
  switch (field.type) {
    case 'group':
    case 'array':
    case 'row':
    case 'collapsible':
      return [{ path: `${path}.fields`, fields: field.fields }]
    case 'tabs':
      return listItems<Tab>(field.tabs).map(([index, tab]) => ({
        path: `${atItem(`${path}.tabs`, tab.label, index)}.fields`,
        fields: tab.fields,
      }))
    case 'blocks':
      return listItems<Block>(field.blocks).map(([index, block]) => ({
        path: `${atItem(`${path}.blocks`, block.slug, index)}.fields`,
        fields: block.fields,
      }))
    default:
      return []
  }
}

/** Items that are not objects are reported by the validator of the field itself. */
function listItems<T>(list: unknown): [index: number, item: T][] {
  if (!Array.isArray(list)) return []
  return [...(list as unknown[]).entries()].filter((entry): entry is [number, T & object] =>
    isRecord(entry[1]),
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isField(value: unknown): value is Field {
  return isRecord(value) && typeof value.type === 'string' && Object.hasOwn(FIELD_TYPES, value.type)
}

function validateFieldsShape(path: string, fields: unknown): ConfigIssue[] {
  if (!isRecord(fields)) return [issue(path, '`fields` must be an object of fields.')]
  return Object.entries(fields).flatMap(([name, field]) => {
    const fieldPath = at(path, name)
    if (!isField(field)) {
      return [
        issue(
          fieldPath,
          `"${name}" is not a field. Create it with \`fields\` from @lontar/core, for example \`fields.text()\`.`,
        ),
      ]
    }
    return nestedFields(fieldPath, field).flatMap((nested) =>
      validateFieldsShape(nested.path, nested.fields),
    )
  })
}

function validateListShape(key: 'collections' | 'globals', list: unknown): ConfigIssue[] {
  if (!Array.isArray(list)) return [issue(key, `\`${key}\` must be an array.`)]
  const kind = key === 'collections' ? 'collection' : 'global'
  return (list as unknown[]).flatMap((item, index) => {
    if (!isRecord(item)) {
      return [
        issue(
          at(key, index),
          `each ${kind} must be an object. Check that the file it is imported from exports it.`,
        ),
      ]
    }
    const path = atItem(key, item.slug, index)
    if (typeof item.slug !== 'string') {
      return [issue(`${path}.slug`, `each ${kind} must have a \`slug\`.`)]
    }
    return validateFieldsShape(`${path}.fields`, item.fields)
  })
}

/**
 * Reports values that are not what the other validators read into: a collection that is
 * `undefined`, a missing `fields`, or a field that was not made with `fields.*`.
 */
export function validateShape(config: { collections: unknown; globals?: unknown }): ConfigIssue[] {
  return [
    ...validateListShape('collections', config.collections),
    ...(config.globals === undefined ? [] : validateListShape('globals', config.globals)),
  ]
}
