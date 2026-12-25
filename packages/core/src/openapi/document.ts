import { claimName, resolveTypeNames, type TypeNames } from '../config/type-names'
import type { Config } from '../config/types'
import { authPaths, authSchemas, SECURITY_SCHEMES } from './auth'
import { addEndpointPaths, ENDPOINTS_TAG } from './custom-endpoints'
import {
  collectionPaths,
  errorResponses,
  globalPaths,
  requestSchemas,
  type DocumentNames,
  type Paths,
  type SharedNames,
} from './operations'
import { sharedParameters, whereSchema } from './parameters'
import { collectionSchema, globalSchema } from './response-schemas'
import type { JsonSchema, OpenApiDocument } from './types'

export interface OpenApiDocumentOptions {
  /** Where the API is mounted. Default: `/api`. */
  basePath?: string
  /** The public URL of the app, such as `https://example.com`. */
  baseURL?: string
}

const DESCRIPTION =
  'Access rules are code, so this document cannot say who may call an operation: one that lists no sign-in as an option may still answer `401` or `403`.'

function resolveSharedNames({ used }: TypeNames): SharedNames {
  // A collection keeps its name, so that it matches the generated types.
  const claim = (name: string) => claimName(used.has(name) ? `Lontar${name}` : name, 'Schema', used)
  return {
    error: claim('Error'),
    where: claim('Where'),
    version: claim('Version'),
    user: claim('User'),
    session: claim('Session'),
    authError: claim('AuthError'),
  }
}

function sharedSchemas(config: Config, names: SharedNames): Record<string, JsonSchema> {
  const string = { type: 'string' }
  return {
    [names.error]: {
      type: 'object',
      properties: {
        error: string,
        message: string,
        issues: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: {
                anyOf: [string, { type: 'array', items: { type: ['string', 'integer'] } }],
              },
              message: string,
              code: { ...string, description: 'The kind of problem, for example `too_small`.' },
            },
            additionalProperties: true,
          },
        },
      },
      required: ['error'],
    },
    [names.where]: whereSchema(names.where),
    [names.version]: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        parentId: { type: 'integer' },
        versionNumber: { type: 'integer' },
        snapshot: {
          type: 'object',
          additionalProperties: true,
          description: 'The values of the document in this version.',
        },
        _status: { type: 'string', enum: ['draft', 'published'] },
        autosave: { type: 'boolean' },
        createdAt: { type: 'string', format: 'date-time' },
        createdBy: { type: ['string', 'null'] },
      },
      required: ['id', 'parentId', 'versionNumber', 'snapshot', '_status', 'autosave', 'createdAt'],
    },
    ...authSchemas(config, names),
  }
}

/** Collection and global schemas come first, in the order of the config. */
function documentSchemas(config: Config, typeNames: TypeNames) {
  const schemas: Record<string, JsonSchema> = {}
  const names = new Map<string, DocumentNames>()
  const ctx = { names: typeNames.collections }

  for (const collection of config.collections) {
    const doc = typeNames.collections.get(collection.slug)!
    const own = {
      doc,
      input: claimName(`${doc}Input`, 'Data', typeNames.used),
      update: claimName(`${doc}Update`, 'Data', typeNames.used),
    }
    names.set(collection.slug, own)
    schemas[own.doc] = collectionSchema(collection, ctx)
    const { input, update } = requestSchemas(collection, 'collection')
    // A new upload is always multipart, which is described where it is used.
    if (!collection.upload) schemas[own.input] = input
    schemas[own.update] = update
  }
  for (const global of config.globals ?? []) {
    const doc = typeNames.globals.get(global.slug)!
    const own = { doc, input: doc, update: claimName(`${doc}Update`, 'Data', typeNames.used) }
    names.set(global.slug, own)
    schemas[own.doc] = globalSchema(global, ctx)
    schemas[own.update] = requestSchemas(global, 'global').update
  }
  return { schemas, names }
}

function documentInfo(config: Config): OpenApiDocument['info'] {
  const info = config.openapi ? config.openapi.info : undefined
  return {
    title: info?.title ?? 'Lontar API',
    version: info?.version ?? '1.0.0',
    description: info?.description ? `${info.description}\n\n${DESCRIPTION}` : DESCRIPTION,
  }
}

function documentServers({ basePath = '/api', baseURL }: OpenApiDocumentOptions) {
  const relative = { url: basePath }
  return baseURL ? [{ url: `${baseURL.replace(/\/$/, '')}${basePath}` }, relative] : [relative]
}

function documentTags({ collections, globals = [], endpoints = [] }: Config) {
  const names = [...collections, ...globals].map(({ slug }) => slug)
  if (endpoints.some(({ openapi }) => openapi !== false)) names.push(ENDPOINTS_TAG)
  return [...new Set([...names, 'auth'])].map((name) => ({ name }))
}

/**
 * Describes the REST API of a config as an OpenAPI 3.1 document (ADR 0034). A pure function of the
 * config: it reads no database and calls no access function.
 */
export function toOpenApiDocument(
  config: Config,
  options: OpenApiDocumentOptions = {},
): OpenApiDocument {
  const globals = config.globals ?? []

  const typeNames = resolveTypeNames(config)
  const shared = resolveSharedNames(typeNames)
  const { schemas, names } = documentSchemas(config, typeNames)

  const paths: Paths = {}
  for (const collection of config.collections) {
    const own = { ...names.get(collection.slug)!, version: shared.version }
    Object.assign(paths, collectionPaths(config, collection, own))
  }
  for (const global of globals) {
    const own = { ...names.get(global.slug)!, version: shared.version }
    Object.assign(paths, globalPaths(config, global, own))
  }
  // After the built-in paths, and with the names of every other schema already taken.
  const endpointSchemas: Record<string, JsonSchema> = {}
  addEndpointPaths(paths, config, { schemas: endpointSchemas, used: typeNames.used })
  Object.assign(paths, authPaths(shared))

  return {
    openapi: '3.1.0',
    info: documentInfo(config),
    servers: documentServers(options),
    tags: documentTags(config),
    paths,
    components: {
      schemas: { ...schemas, ...endpointSchemas, ...sharedSchemas(config, shared) },
      responses: errorResponses(shared.error),
      parameters: sharedParameters(config, shared.where),
      securitySchemes: SECURITY_SCHEMES,
    },
  }
}
