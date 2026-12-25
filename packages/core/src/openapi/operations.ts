import { slugToIdentifier } from '../config/define-config'
import { toClientCollection, toClientGlobal } from '../config/to-client-config'
import type { CollectionConfig, Config, GlobalConfig } from '../config/types'
import { limitParameter, pickParameters } from './parameters'
import { toRequestSchema } from './request-schemas'
import {
  jsonContent,
  schemaRef,
  type JsonSchema,
  type OpenApiOperation,
  type OpenApiPathItem,
  type OpenApiReference,
  type OpenApiResponse,
} from './types'

/** Names in `components.schemas` that do not come from a collection or global. */
export interface SharedNames {
  error: string
  where: string
  version: string
  user: string
  session: string
  authError: string
}

/** The names of one collection or global. */
export interface DocumentNames {
  doc: string
  input: string
  update: string
}

export type Paths = Record<string, OpenApiPathItem>

const ERROR_RESPONSES = {
  400: 'BadRequest',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'NotFound',
  409: 'Conflict',
  413: 'PayloadTooLarge',
  429: 'TooManyRequests',
} as const
type ErrorStatus = keyof typeof ERROR_RESPONSES

export function errorResponses(errorName: string): Record<string, OpenApiResponse> {
  const content = jsonContent(schemaRef(errorName))
  const retryAfter = {
    'Retry-After': { description: 'Seconds to wait.', schema: { type: 'integer' } },
  }
  return {
    BadRequest: { description: 'The request is not valid. `issues` lists each problem.', content },
    Unauthorized: { description: 'Not signed in, or the API key is not valid.', content },
    Forbidden: { description: 'The user may not do this.', content },
    NotFound: {
      description: 'It does not exist, or the user may not know that it does.',
      content,
    },
    Conflict: { description: 'Another document still refers to it.', content },
    PayloadTooLarge: { description: 'The file is too large.', content },
    TooManyRequests: { description: 'Too many requests.', headers: retryAfter, content },
  }
}

export function errors(...statuses: ErrorStatus[]): Record<string, OpenApiReference> {
  return Object.fromEntries(
    statuses.map((status) => [
      String(status),
      { $ref: `#/components/responses/${ERROR_RESPONSES[status]}` },
    ]),
  )
}

/** Access functions decide who may call these, so signing in is optional in the document. */
const ANYONE: Record<string, string[]>[] = [{ session: [] }, { apiKey: [] }, {}]

function ok(description: string, schema: JsonSchema, status = '200') {
  return { [status]: { description, content: jsonContent(schema) } }
}

function pageOf(items: JsonSchema): JsonSchema {
  const integer = { type: 'integer' }
  return {
    type: 'object',
    properties: {
      docs: { type: 'array', items },
      totalDocs: integer,
      limit: integer,
      page: integer,
      totalPages: integer,
    },
    required: ['docs', 'totalDocs', 'limit', 'page', 'totalPages'],
  }
}

type OperationParts = Pick<OpenApiOperation, 'summary' | 'responses'> &
  Partial<Pick<OpenApiOperation, 'description' | 'requestBody'>> & {
    parameters?: OpenApiOperation['parameters']
  }

/** Builds the operations of one collection or global: same tag, ID prefix and security. */
function operationBuilder(prefix: string, tag: string) {
  return (name: string, { summary, description, ...parts }: OperationParts): OpenApiOperation => ({
    operationId: `${prefix}_${name}`,
    summary,
    ...(description ? { description } : {}),
    tags: [tag],
    security: ANYONE,
    ...parts,
  })
}

const FILE: JsonSchema = { type: 'string', format: 'binary' }

function withFile(schema: JsonSchema, required: boolean): JsonSchema {
  const names = [...(required ? ['file'] : []), ...((schema.required as string[]) ?? [])]
  return {
    ...schema,
    properties: { file: FILE, ...(schema.properties as Record<string, JsonSchema>) },
    ...(names.length > 0 ? { required: names } : {}),
  }
}

const jsonBody = (name: string) => ({ required: true, content: jsonContent(schemaRef(name)) })

function versionPaths(
  config: Config,
  owner: CollectionConfig | GlobalConfig,
  base: string,
  operation: ReturnType<typeof operationBuilder>,
  names: DocumentNames & Pick<SharedNames, 'version'>,
  isGlobal: boolean,
): Paths {
  const paths: Paths = {}
  const pick = (...list: string[]) =>
    pickParameters(config, owner, isGlobal ? list : ['id', ...list])
  if (owner.versions?.drafts) {
    const responses = {
      ...ok('The document.', schemaRef(names.doc)),
      ...errors(400, 401, 403, 404, 429),
    }
    const parameters = pick('depth', 'locale')
    paths[`${base}/publish`] = {
      post: operation('publish', { summary: 'Publish the latest draft', parameters, responses }),
    }
    paths[`${base}/unpublish`] = {
      post: operation('unpublish', { summary: 'Return to draft', parameters, responses }),
    }
  }
  if (owner.versions) {
    const pagination = 'pagination' in owner ? owner.pagination : undefined
    paths[`${base}/versions`] = {
      get: operation('findVersions', {
        summary: 'List the version history',
        parameters: [...pick('sort', 'page', 'locale'), limitParameter(config, pagination)],
        responses: {
          ...ok('A page of versions.', pageOf(schemaRef(names.version))),
          ...errors(400, 401, 403, 404, 429),
        },
      }),
    }
    paths[`${base}/versions/{versionId}`] = {
      get: operation('findVersionByID', {
        summary: 'Get a version',
        parameters: pick('versionId', 'locale'),
        responses: {
          ...ok('The version.', schemaRef(names.version)),
          ...errors(400, 401, 403, 404, 429),
        },
      }),
    }
    paths[`${base}/versions/{versionId}/restore`] = {
      post: operation('restoreVersion', {
        summary: 'Restore a version',
        parameters: pick('versionId', 'draft', 'depth', 'locale'),
        responses: {
          ...ok('The document.', schemaRef(names.doc)),
          ...errors(400, 401, 403, 404, 429),
        },
      }),
    }
  }
  return paths
}

function createOperation(
  config: Config,
  collection: CollectionConfig,
  names: DocumentNames,
  operation: ReturnType<typeof operationBuilder>,
): OpenApiOperation {
  const input = collection.upload
    ? {
        required: true,
        content: {
          'multipart/form-data': {
            schema: withFile(toRequestSchema(toClientCollection(collection).fields), true),
          },
        },
      }
    : jsonBody(names.input)
  return operation('create', {
    summary: collection.upload ? 'Upload a file' : 'Create a document',
    parameters: pickParameters(config, collection, ['draft', 'depth', 'locale']),
    requestBody: input,
    responses: {
      ...ok('The new document.', schemaRef(names.doc), '201'),
      ...errors(400, 401, 403, ...(collection.upload ? [413 as const] : []), 429),
    },
  })
}

function updateOperation(
  config: Config,
  collection: CollectionConfig,
  names: DocumentNames,
  operation: ReturnType<typeof operationBuilder>,
): OpenApiOperation {
  const body = jsonBody(names.update)
  if (collection.upload) {
    const fields = toRequestSchema(toClientCollection(collection).fields, true)
    Object.assign(body.content, { 'multipart/form-data': { schema: withFile(fields, false) } })
  }
  return operation('update', {
    summary: 'Update a document',
    description: 'Fields that are left out keep their value.',
    parameters: pickParameters(config, collection, ['id', 'draft', 'depth', 'locale']),
    requestBody: body,
    responses: {
      ...ok('The updated document.', schemaRef(names.doc)),
      ...errors(400, 401, 403, 404, ...(collection.upload ? [413 as const] : []), 429),
    },
  })
}

function filePath(slug: string, operation: ReturnType<typeof operationBuilder>): Paths {
  return {
    [`/${slug}/file/{filename}`]: {
      get: operation('getFile', {
        summary: 'Download a file',
        parameters: [{ name: 'filename', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'The file.',
            content: { '*/*': { schema: FILE } },
          },
          ...errors(400, 401, 403, 404, 429),
        },
      }),
    },
  }
}

export function collectionPaths(
  config: Config,
  collection: CollectionConfig,
  names: DocumentNames & Pick<SharedNames, 'version'>,
): Paths {
  const { slug } = collection
  const operation = operationBuilder(slugToIdentifier(slug), slug)
  const pick = (...list: string[]) => pickParameters(config, collection, list)
  const document = ok('The document.', schemaRef(names.doc))
  return {
    [`/${slug}`]: {
      get: operation('find', {
        summary: 'List documents',
        parameters: [
          ...pick('where', 'sort', 'page', 'depth', 'draft', 'locale'),
          limitParameter(config, collection.pagination),
        ],
        responses: {
          ...ok('A page of documents.', pageOf(schemaRef(names.doc))),
          ...errors(400, 401, 403, 429),
        },
      }),
      post: createOperation(config, collection, names, operation),
    },
    [`/${slug}/{id}`]: {
      get: operation('findByID', {
        summary: 'Get a document',
        parameters: pick('id', 'depth', 'draft', 'locale'),
        responses: { ...document, ...errors(400, 401, 403, 404, 429) },
      }),
      patch: updateOperation(config, collection, names, operation),
      delete: operation('delete', {
        summary: 'Delete a document',
        parameters: pick('id', 'locale'),
        responses: {
          ...ok('The document that was deleted.', schemaRef(names.doc)),
          ...errors(400, 401, 403, 404, 409, 429),
        },
      }),
    },
    ...versionPaths(config, collection, `/${slug}/{id}`, operation, names, false),
    ...(collection.upload ? filePath(slug, operation) : {}),
  }
}

export function globalPaths(
  config: Config,
  global: GlobalConfig,
  names: DocumentNames & Pick<SharedNames, 'version'>,
): Paths {
  const base = `/globals/${global.slug}`
  const operation = operationBuilder(`globals_${slugToIdentifier(global.slug)}`, global.slug)
  const parameters = pickParameters(config, global, ['depth', 'draft', 'locale'])
  const responses = {
    ...ok('The global.', schemaRef(names.doc)),
    ...errors(400, 401, 403, 429),
  }
  return {
    [base]: {
      get: operation('get', { summary: 'Get the global', parameters, responses }),
      patch: operation('update', {
        summary: 'Update the global',
        description: 'Fields that are left out keep their value.',
        parameters,
        requestBody: jsonBody(names.update),
        responses,
      }),
    },
    ...versionPaths(config, global, base, operation, names, true),
  }
}

export function requestSchemas(
  owner: CollectionConfig | GlobalConfig,
  kind: 'collection' | 'global',
): { input: JsonSchema; update: JsonSchema } {
  const { fields } =
    kind === 'collection' ? toClientCollection(owner) : toClientGlobal(owner as GlobalConfig)
  return { input: toRequestSchema(fields), update: toRequestSchema(fields, true) }
}
