import { isRecord, LontarApiError } from './errors'
import { createSend, type Query, type SendOptions } from './request'
import type {
  ClientOptions,
  ClientTypes,
  FindOptions,
  LontarClient,
  RequestOptions,
  UntypedConfig,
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
    create: (slug, data, options) => send(collection(slug), toRequest(options, 'POST', data)),
    update: (slug, id, data, options) =>
      send(document(slug, id), toRequest(options, 'PATCH', data)),
    delete: (slug, id, options) => send(document(slug, id), toRequest(options, 'DELETE')),
    findGlobal: (slug, options) => send(global(slug), toRequest(options)),
    updateGlobal: (slug, data, options) => send(global(slug), toRequest(options, 'PATCH', data)),
  }
}
