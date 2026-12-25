import { z } from 'zod'
import type { ClientField } from '../client/client-config'
import { flattenClientFields } from '../client/flatten'
import { clientFieldsToZod } from '../client/zod'
import type { JsonSchema } from './types'

const isRecord = (value: unknown): value is JsonSchema =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Removes join fields, which the server rejects, and makes conditional fields optional: whether
 * one is required depends on the other values.
 */
function relaxFields(fields: readonly ClientField[]): ClientField[] {
  return flattenClientFields(fields)
    .filter((field) => field.type !== 'join')
    .map((field) => {
      const relaxed = {
        ...field,
        required: field.required && !field.condition,
        condition: undefined,
      } as ClientField
      if (relaxed.type === 'group' || relaxed.type === 'array') {
        return { ...relaxed, fields: relaxFields(relaxed.fields) }
      }
      if (relaxed.type === 'blocks') {
        const blocks = relaxed.blocks.map((b) => ({ ...b, fields: relaxFields(b.fields) }))
        return { ...relaxed, blocks }
      }
      return relaxed
    })
}

/** Merges the nested `anyOf` that `.or()` and `.nullish()` produce into one. */
function simplify(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(simplify)
  if (!isRecord(schema)) return schema
  const result = Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [key, simplify(value)]),
  )
  if (!Array.isArray(result.anyOf)) return result

  const { anyOf, ...rest } = result
  const options = (anyOf as JsonSchema[]).flatMap((option) =>
    Array.isArray(option.anyOf) && Object.keys(option).length === 1
      ? (option.anyOf as JsonSchema[])
      : [option],
  )
  // An option without rules accepts everything, and so does the whole.
  if (options.some((option) => Object.keys(option).length === 0)) return rest
  return { ...rest, anyOf: options }
}

const DATE: JsonSchema = {
  type: 'string',
  description: 'A date that `Date.parse` accepts, such as ISO 8601.',
}

/** The JSON Schema of the Zod schema that validates a create (or, with `partial`, an update). */
export function toRequestSchema(fields: readonly ClientField[], partial = false): JsonSchema {
  const zodSchema = clientFieldsToZod(relaxFields(fields), { partial })
  const schema = z.toJSONSchema(zodSchema, {
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema: { _zod: zod }, jsonSchema }) => {
      // `z.date()` is for the Local API. Over HTTP a date is always a string.
      const isDate =
        zod.def.type === 'union' && zod.def.options.some((o) => o._zod.def.type === 'date')
      if (!isDate) return
      delete jsonSchema.anyOf
      Object.assign(jsonSchema, DATE)
    },
  })
  const { $schema: _, ...rest } = simplify(schema) as JsonSchema
  return rest
}
