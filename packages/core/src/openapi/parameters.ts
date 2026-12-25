import { extractLocaleCodes } from '../operations/locale'
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  type Config,
  type PaginationConfig,
  type VersionsConfig,
} from '../config/types'
import { schemaRef, type JsonSchema, type OpenApiParameter, type OpenApiReference } from './types'

type Parameter = OpenApiParameter | OpenApiReference

const parameterRef = (name: string): OpenApiReference => ({
  $ref: `#/components/parameters/${name}`,
})

function localeParameters(config: Config): Record<string, OpenApiParameter> {
  if (!config.localization) return {}
  const codes = extractLocaleCodes(config)
  return {
    locale: {
      name: 'locale',
      in: 'query',
      description:
        'The locale to read or write. `all` uses an object with one value per locale for each localized field, instead of the shape in the schemas.',
      schema: {
        type: 'string',
        enum: [...codes, 'all'],
        default: config.localization.defaultLocale,
      },
    },
    fallbackLocale: {
      name: 'fallbackLocale',
      in: 'query',
      description: 'The locale to use for values without a translation, or `none`.',
      schema: { type: 'string', enum: [...codes, 'none'] },
    },
  }
}

/** Parameters that are the same for every operation, for `components.parameters`. */
export function sharedParameters(
  config: Config,
  whereName: string,
): Record<string, OpenApiParameter> {
  return {
    where: {
      name: 'where',
      in: 'query',
      description:
        'A filter, as JSON. The bracket form `where[title][equals]=Hello` works too, but OpenAPI cannot describe it.',
      content: { 'application/json': { schema: schemaRef(whereName) } },
    },
    sort: {
      name: 'sort',
      in: 'query',
      description: 'Field names separated by commas. A leading `-` sorts descending.',
      schema: { type: 'string' },
    },
    page: { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
    depth: {
      name: 'depth',
      in: 'query',
      description: 'How many levels of relationships to replace with their documents.',
      schema: { type: 'integer', minimum: 0, maximum: 10, default: 0 },
    },
    draft: {
      name: 'draft',
      in: 'query',
      description: 'Read the latest draft, or save as a draft without publishing.',
      schema: { type: 'boolean', default: false },
    },
    id: { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
    versionId: {
      name: 'versionId',
      in: 'path',
      required: true,
      schema: { type: 'integer', minimum: 1 },
    },
    ...localeParameters(config),
  }
}

export function limitParameter(
  config: Config,
  pagination: PaginationConfig | undefined = undefined,
): OpenApiParameter {
  const maximum = pagination?.maxLimit ?? config.pagination?.maxLimit ?? MAX_LIMIT
  const defaultLimit = pagination?.defaultLimit ?? config.pagination?.defaultLimit ?? DEFAULT_LIMIT
  return {
    name: 'limit',
    in: 'query',
    description: `Documents per page. A higher number than ${maximum} is read as ${maximum}.`,
    schema: { type: 'integer', minimum: 1, default: Math.min(defaultLimit, maximum) },
  }
}

/** References to the shared parameters an operation takes, without the ones that do not apply. */
export function pickParameters(
  config: Config,
  owner: { versions?: VersionsConfig },
  names: readonly string[],
): Parameter[] {
  return names
    .filter((name) => name !== 'draft' || Boolean(owner.versions?.drafts))
    .flatMap((name) => {
      if (name !== 'locale') return [parameterRef(name)]
      return config.localization ? [parameterRef('locale'), parameterRef('fallbackLocale')] : []
    })
}

const FILTER_VALUE: JsonSchema = { type: ['string', 'number', 'boolean', 'null'] }

/** The filter language of `where`. Field names are not listed: paths such as `seo.title` are valid. */
export function whereSchema(name: string): JsonSchema {
  const comparison = Object.fromEntries(
    [
      'equals',
      'not_equals',
      'contains',
      'greater_than',
      'less_than',
      'greater_than_equal',
      'less_than_equal',
    ].map((operator) => [operator, FILTER_VALUE]),
  )
  const list = { type: 'array', items: schemaRef(name) }
  return {
    type: 'object',
    description:
      'Conditions by field name, or by path (`seo.title`), all of which must match. A relationship is compared by ID.',
    properties: { and: list, or: list },
    additionalProperties: {
      anyOf: [
        FILTER_VALUE,
        {
          type: 'object',
          properties: { ...comparison, in: { type: 'array', items: FILTER_VALUE } },
          additionalProperties: false,
        },
      ],
    },
    examples: [{ or: [{ title: { contains: 'palm' } }, { views: { greater_than: 100 } }] }],
  }
}
