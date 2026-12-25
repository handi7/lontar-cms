import { z } from 'zod'
import { slugToIdentifier } from '../config/define-config'
import { claimName, toPascalCase } from '../config/type-names'
import type { Config, Endpoint, EndpointSchema } from '../config/types'
import { isZodSchema } from '../config/validate-endpoint-openapi'
import { errors, type Paths } from './operations'
import {
  jsonContent,
  schemaRef,
  type JsonSchema,
  type OpenApiOperation,
  type OpenApiParameter,
  type OpenApiReference,
} from './types'

/** Where converted schemas that refer to themselves are stored. */
interface SchemaStore {
  schemas: Record<string, JsonSchema>
  used: Set<string>
}

/** Points the references inside a converted schema at its place in the document. */
function moveReferences(value: unknown, target: string): unknown {
  if (Array.isArray(value)) return value.map((item) => moveReferences(item, target))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const isLocal = key === '$ref' && typeof item === 'string' && /^#(\/\$defs\/|$)/.test(item)
      return [key, isLocal ? `${target}${item.slice(1)}` : moveReferences(item, target)]
    }),
  )
}

function convert(
  schema: EndpointSchema,
  io: 'input' | 'output',
  name: string,
  store: SchemaStore,
): JsonSchema {
  if (!isZodSchema(schema)) return schema
  const { $schema: _, ...converted } = z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'date') {
        Object.assign(jsonSchema, { type: 'string', format: 'date-time' })
      }
    },
  }) as JsonSchema
  if (!JSON.stringify(converted).includes('"$ref":"#')) return converted

  const unique = claimName(name, 'Schema', store.used)
  store.schemas[unique] = moveReferences(converted, `#/components/schemas/${unique}`) as JsonSchema
  return schemaRef(unique)
}

function pathParameters(path: string): (OpenApiParameter | OpenApiReference)[] {
  return [...path.matchAll(/:(\w+)/g)].map(([, name]) =>
    name === 'id'
      ? { $ref: '#/components/parameters/id' }
      : { name: name!, in: 'path', required: true, schema: { type: 'string' } },
  )
}

function queryParameters(
  converted: JsonSchema | undefined,
  { schemas }: SchemaStore,
): OpenApiParameter[] {
  if (!converted) return []
  const ref = converted.$ref
  const query = typeof ref === 'string' ? schemas[ref.split('/').at(-1)!]! : converted
  const required = (query.required as string[] | undefined) ?? []
  return Object.entries((query.properties as Record<string, JsonSchema> | undefined) ?? {}).map(
    ([name, schema]) => ({
      name,
      in: 'query',
      ...(required.includes(name) ? { required: true } : {}),
      schema,
    }),
  )
}

/** Without `access` a user is needed. With it, the function may also accept anyone. */
function security(endpoint: Endpoint): Record<string, string[]>[] {
  return [
    { session: [] },
    ...(endpoint.apiKey ? [{ apiKey: [] }] : []),
    ...(endpoint.access ? [{}] : []),
  ]
}

function endpointResponses(endpoint: Endpoint, schema?: JsonSchema): OpenApiOperation['responses'] {
  const hasId = endpoint.path.split('/').includes(':id')
  return {
    200: schema
      ? { description: 'The result.', content: jsonContent(schema) }
      : { description: 'Whatever the endpoint returns.' },
    ...(hasId ? errors(400) : {}),
    ...errors(401, 403),
    ...(endpoint.rateLimit ? errors(429) : {}),
  }
}

function describeEndpoint(
  endpoint: Endpoint,
  prefix: string,
  tag: string,
  store: SchemaStore,
): OpenApiOperation {
  const { summary = endpoint.name, description, query, body, response } = endpoint.openapi || {}
  const operationId = `${prefix}endpoint_${slugToIdentifier(endpoint.name)}`
  const toSchema = (schema: EndpointSchema | undefined, io: 'input' | 'output', suffix: string) =>
    schema && convert(schema, io, `${toPascalCase(operationId)}${suffix}`, store)

  const parameters = [
    ...pathParameters(endpoint.path),
    ...queryParameters(toSchema(query, 'input', 'Query'), store),
  ]
  const bodySchema = toSchema(body, 'input', 'Body')
  return {
    operationId,
    summary,
    ...(description ? { description } : {}),
    tags: [tag],
    security: security(endpoint),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(bodySchema ? { requestBody: { required: true, content: jsonContent(bodySchema) } } : {}),
    responses: endpointResponses(endpoint, toSchema(response, 'output', 'Response')),
  }
}

/** The tag of endpoints that belong to no collection or global. */
export const ENDPOINTS_TAG = 'endpoints'

/** Adds the custom endpoints to `paths`. One path can hold several methods. */
export function addEndpointPaths(paths: Paths, config: Config, store: SchemaStore): void {
  const add = (
    endpoints: readonly Endpoint[] | undefined,
    base: string,
    prefix: string,
    tag: string,
  ) => {
    for (const endpoint of endpoints ?? []) {
      if (endpoint.openapi === false) continue
      const path = `${base}${endpoint.path}`.replace(/:(\w+)/g, '{$1}')
      paths[path] = {
        ...paths[path],
        [endpoint.method]: describeEndpoint(endpoint, prefix, tag, store),
      }
    }
  }
  for (const { slug, endpoints } of config.collections) {
    add(endpoints, `/${slug}`, `${slugToIdentifier(slug)}_`, slug)
  }
  for (const { slug, endpoints } of config.globals ?? []) {
    add(endpoints, `/globals/${slug}`, `globals_${slugToIdentifier(slug)}_`, slug)
  }
  add(config.endpoints, '', '', ENDPOINTS_TAG)
}
