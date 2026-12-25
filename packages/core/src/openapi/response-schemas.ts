import type { CollectionConfig, GlobalConfig, VersionsConfig } from '../config/types'
import type { Field, SelectOption } from '../fields/types'
import { schemaRef, type JsonSchema } from './types'

/*
 * What a document looks like when it is read. Shape and nullability only: a stored value may be
 * older than the limits in the config, so those belong to the request schemas.
 */

const ID: JsonSchema = { type: 'integer' }
const ANY_OBJECT: JsonSchema = { type: 'object', additionalProperties: true }

interface SchemaContext {
  /** Collection slug to schema name. */
  names: ReadonlyMap<string, string>
}

type Converter<T> = (field: T, ctx: SchemaContext) => JsonSchema

function listOf(items: JsonSchema): JsonSchema {
  return { type: 'array', items }
}

const string = (): JsonSchema => ({ type: 'string' })

function optionsSchema(options: readonly SelectOption[]): JsonSchema {
  const values = options.map((option) => (typeof option === 'string' ? option : option.value))
  return values.length > 0 ? { type: 'string', enum: values } : { type: 'string' }
}

function documentRef(slug: string, ctx: SchemaContext): JsonSchema {
  const name = ctx.names.get(slug)
  return name ? schemaRef(name) : ANY_OBJECT
}

/** An ID, or the document when `depth` populates it. */
function relatedSchema(slug: string, ctx: SchemaContext): JsonSchema {
  return { anyOf: [ID, documentRef(slug, ctx)] }
}

function relationshipSchema(relationTo: string | readonly string[], ctx: SchemaContext) {
  if (typeof relationTo === 'string') return relatedSchema(relationTo, ctx)
  return {
    anyOf: relationTo.map((slug) => ({
      type: 'object',
      properties: { relationTo: { const: slug }, value: relatedSchema(slug, ctx) },
      required: ['relationTo', 'value'],
    })),
  }
}

// A record keyed by type, so a new field type without a schema is a type error.
const SCHEMA_BY_TYPE: {
  [K in Exclude<Field['type'], 'tabs' | 'row' | 'collapsible'>]: Converter<
    Extract<Field, { type: K }>
  >
} = {
  text: (field) => (field.hasMany ? listOf(string()) : string()),
  number: (field) => {
    const number = { type: field.integer ? 'integer' : 'number' }
    return field.hasMany ? listOf(number) : number
  },
  textarea: string,
  code: string,
  email: string,
  slug: string,
  checkbox: () => ({ type: 'boolean' }),
  select: (field) => optionsSchema(field.options),
  radio: (field) => optionsSchema(field.options),
  date: () => ({ type: 'string', description: 'An ISO 8601 date.' }),
  richText: () => ({ ...ANY_OBJECT, description: 'A Tiptap document.' }),
  json: () => ({ description: 'Any JSON value.' }),
  point: () => ({
    type: 'array',
    prefixItems: [{ type: 'number' }, { type: 'number' }],
    minItems: 2,
    maxItems: 2,
    description: 'Longitude and latitude.',
  }),
  relationship: (field, ctx) => {
    const relation = relationshipSchema(field.relationTo, ctx)
    return field.hasMany ? listOf(relation) : relation
  },
  upload: (field, ctx) => relatedSchema(field.relationTo, ctx),
  group: (field, ctx) => objectSchema(field.fields, ctx),
  array: (field, ctx) => listOf(objectSchema(field.fields, ctx, { id: string() })),
  blocks: (field, ctx) =>
    listOf({
      anyOf: field.blocks.map((block) =>
        objectSchema(block.fields, ctx, { id: string(), blockType: { const: block.slug } }),
      ),
    }),
  join: (field, ctx) => ({
    type: 'object',
    properties: {
      docs: listOf(documentRef(field.collection, ctx)),
      totalDocs: { type: 'integer' },
    },
    required: ['docs', 'totalDocs'],
    readOnly: true,
  }),
}

interface FlatField {
  name: string
  field: Exclude<Field, { type: 'tabs' | 'row' | 'collapsible' }>
  /** Has a condition, itself or through a layout field around it. */
  conditional: boolean
}

/** Moves the fields inside layout fields up, and remembers whether a condition applies. */
function flatten(fields: Record<string, Field>, conditional = false): FlatField[] {
  return Object.entries(fields).flatMap(([name, field]) => {
    const applies = conditional || Boolean(field.admin?.condition)
    if (field.type === 'tabs') {
      return field.tabs.flatMap((tab) =>
        flatten(tab.fields, applies || Boolean(tab.admin?.condition)),
      )
    }
    if (field.type === 'row' || field.type === 'collapsible') return flatten(field.fields, applies)
    return [{ name, field, conditional: applies }]
  })
}

function fieldSchema(field: FlatField['field'], ctx: SchemaContext): JsonSchema {
  // TypeScript cannot match `field.type` to its converter's parameter, hence the cast.
  const convert = SCHEMA_BY_TYPE[field.type] as Converter<typeof field>
  const schema = convert(field, ctx)
  return field.label ? { title: field.label, ...schema } : schema
}

function nullable(schema: JsonSchema): JsonSchema {
  if (typeof schema.type === 'string' && !schema.enum) {
    return { ...schema, type: [schema.type, 'null'] }
  }
  // A JSON field without a type already accepts null.
  if (!schema.type && !schema.anyOf) return schema
  const { title, description, ...rest } = schema
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    anyOf: [
      ...(Array.isArray(rest.anyOf) ? (rest.anyOf as JsonSchema[]) : [rest]),
      { type: 'null' },
    ],
  }
}

function objectSchema(
  fields: Record<string, Field>,
  ctx: SchemaContext,
  system: Record<string, JsonSchema> = {},
): JsonSchema {
  const properties: Record<string, JsonSchema> = { ...system }
  const required = Object.keys(system)
  for (const { name, field, conditional } of flatten(fields)) {
    const schema = fieldSchema(field, ctx)
    const always = Boolean(field.required) && !conditional
    properties[name] = always || field.type === 'join' ? schema : nullable(schema)
    // Left out of the response for a user who may not read it.
    if (always && !field.access?.read) required.push(name)
  }
  return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) }
}

function systemProperties(hasDrafts: boolean): Record<string, JsonSchema> {
  const timestamp = { type: 'string', format: 'date-time' }
  return {
    id: ID,
    ...(hasDrafts ? { _status: { type: 'string', enum: ['draft', 'published'] } } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

const FILE_PROPERTIES: Record<string, JsonSchema> = {
  filename: { type: 'string' },
  url: { type: 'string' },
  mimeType: { type: 'string' },
  filesize: { type: 'integer', description: 'In bytes.' },
}

const IMAGE_SIZE: JsonSchema = {
  type: 'object',
  properties: { ...FILE_PROPERTIES, width: { type: 'integer' }, height: { type: 'integer' } },
  required: [...Object.keys(FILE_PROPERTIES), 'width', 'height'],
}

function uploadSizes(upload: CollectionConfig['upload']): JsonSchema {
  const sizes = typeof upload === 'object' ? Object.keys(upload.sizes ?? {}) : []
  if (sizes.length === 0) return { type: ['object', 'null'], additionalProperties: IMAGE_SIZE }
  return {
    type: ['object', 'null'],
    properties: Object.fromEntries(sizes.map((size) => [size, IMAGE_SIZE])),
  }
}

function addDraftState(schema: JsonSchema, { versions }: { versions?: VersionsConfig }): void {
  if (!versions?.drafts) return
  Object.assign(schema.properties as Record<string, JsonSchema>, {
    _isPublished: {
      type: 'boolean',
      description: 'Whether a published version exists, also when this is a newer draft.',
    },
  })
}

export function collectionSchema(collection: CollectionConfig, ctx: SchemaContext): JsonSchema {
  const system = {
    ...systemProperties(Boolean(collection.versions?.drafts)),
    ...(collection.upload ? FILE_PROPERTIES : {}),
  }
  const schema = objectSchema(collection.fields, ctx, system)
  addDraftState(schema, collection)
  if (collection.upload) {
    Object.assign(schema.properties as Record<string, JsonSchema>, {
      width: { type: ['integer', 'null'] },
      height: { type: ['integer', 'null'] },
      sizes: uploadSizes(collection.upload),
    })
  }
  return schema
}

export function globalSchema(global: GlobalConfig, ctx: SchemaContext): JsonSchema {
  const system = systemProperties(Boolean(global.versions?.drafts))
  const schema = objectSchema(global.fields, ctx, system)
  addDraftState(schema, global)
  return schema
}
