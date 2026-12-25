import { isRecord, LontarApiError } from './errors'
import { createSend, type Query, type Send, type SendOptions } from './request'
import { toUploadForm } from './upload'
import type {
  AuthClient,
  ClientOptions,
  ClientTypes,
  FindOptions,
  LontarClient,
  RequestOptions,
  SaveOptions,
  UntypedConfig,
  User,
} from './types'

/** Every option of every method, since each method passes on what it was given. */
type AnyOptions = Partial<FindOptions<UntypedConfig>>

function toQuery(options: AnyOptions): Query {
  const { where, sort, limit, page, depth, draft, locale, fallbackLocale } = options
  return {
    where: where && JSON.stringify(where),
    sort,
    limit,
    page,
    depth,
    draft,
    locale,
    fallbackLocale: fallbackLocale === false ? 'none' : fallbackLocale,
  }
}

function toRequest(
  options: AnyOptions & RequestOptions = {},
  method = 'GET',
  body?: unknown,
): SendOptions {
  const { signal, headers, fetchOptions } = options
  return { method, body, query: toQuery(options), signal, headers, fetchOptions }
}

function toSaveRequest(options: SaveOptions<UntypedConfig> = {}, method: string, data: object) {
  const { file, filename } = options
  return toRequest(options, method, file ? toUploadForm(data, file, filename) : data)
}

function createAuth(send: Send): AuthClient {
  return {
    signIn: async (credentials, options) => {
      const request = { ...options, method: 'POST', body: credentials }
      return (await send<{ user: User }>('/auth/sign-in/email', request)).user
    },
    signOut: async (options) => {
      await send('/auth/sign-out', { ...options, method: 'POST', body: {} })
    },
    me: async (options) => (await send<{ user: User | null }>('/_lontar/me', options)).user,
  }
}

/** A `404` of Lontar itself, not of a web server at a wrong address. */
function isNotFound(error: unknown): boolean {
  return error instanceof LontarApiError && error.status === 404 && isRecord(error.body)
}

/** Creates a client for the REST API of a Lontar app. Pass the generated `Config` as type. */
export function createClient<T extends ClientTypes = UntypedConfig>(
  options: ClientOptions,
): LontarClient<T> {
  const send = createSend(options)
  const collection = (slug: string) => `/${encodeURIComponent(slug)}`
  const document = (slug: string, id: number | string) =>
    `${collection(slug)}/${encodeURIComponent(id)}`
  const global = (slug: string) => `/globals/${encodeURIComponent(slug)}`
  const version = (owner: string, versionId: number | string) =>
    `${owner}/versions/${encodeURIComponent(versionId)}`

  return {
    find: (slug, options) => send(collection(slug), toRequest(options)),
    findByID: async (slug, id, options) => {
      try {
        return await send(document(slug, id), toRequest(options))
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    create: (slug, data, options) => send(collection(slug), toSaveRequest(options, 'POST', data)),
    update: (slug, id, data, options) =>
      send(document(slug, id), toSaveRequest(options, 'PATCH', data)),
    delete: (slug, id, options) => send(document(slug, id), toRequest(options, 'DELETE')),
    publish: (slug, id, options) =>
      send(`${document(slug, id)}/publish`, toRequest(options, 'POST')),
    unpublish: (slug, id, options) =>
      send(`${document(slug, id)}/unpublish`, toRequest(options, 'POST')),
    findVersions: (slug, id, options) => send(`${document(slug, id)}/versions`, toRequest(options)),
    findVersionByID: (slug, id, versionId, options) =>
      send(version(document(slug, id), versionId), toRequest(options)),
    restoreVersion: (slug, id, versionId, options) =>
      send(`${version(document(slug, id), versionId)}/restore`, toRequest(options, 'POST')),

    findGlobal: (slug, options) => send(global(slug), toRequest(options)),
    updateGlobal: (slug, data, options) => send(global(slug), toRequest(options, 'PATCH', data)),
    publishGlobal: (slug, options) => send(`${global(slug)}/publish`, toRequest(options, 'POST')),
    unpublishGlobal: (slug, options) =>
      send(`${global(slug)}/unpublish`, toRequest(options, 'POST')),
    findGlobalVersions: (slug, options) => send(`${global(slug)}/versions`, toRequest(options)),
    findGlobalVersionByID: (slug, versionId, options) =>
      send(version(global(slug), versionId), toRequest(options)),
    restoreGlobalVersion: (slug, versionId, options) =>
      send(`${version(global(slug), versionId)}/restore`, toRequest(options, 'POST')),

    auth: createAuth(send),
    request: (path, { method, ...options } = {}) =>
      send(path.startsWith('/') ? path : `/${path}`, {
        ...options,
        method: method ?? (options.body === undefined ? 'GET' : 'POST'),
      }),
  }
}
