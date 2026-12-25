import { LontarApiError, toApiError } from './errors'
import type { ClientOptions, RequestOptions } from './types'

export type QueryValue = string | number | boolean | null | undefined
export type Query = Record<string, QueryValue>

export interface SendOptions extends RequestOptions {
  method?: string
  query?: Query
  /** Sent as JSON, unless it is `FormData`. */
  body?: unknown
}

export type Send = <T>(path: string, options?: SendOptions) => Promise<T>

function toQueryString(query: Query = {}): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(name, String(value))
  }
  const text = params.toString()
  return text && `?${text}`
}

const isForm = (body: unknown): body is FormData => body instanceof FormData

async function resolveHeaders(client: ClientOptions, options: SendOptions): Promise<Headers> {
  const shared = typeof client.headers === 'function' ? await client.headers() : client.headers
  const headers = new Headers(shared)
  if (client.apiKey) headers.set('x-api-key', client.apiKey)
  // The browser adds the content type of a form itself, with its boundary.
  if (options.body !== undefined && !isForm(options.body)) {
    headers.set('Content-Type', 'application/json')
  }
  // Last, so that one call can replace anything.
  new Headers(options.headers).forEach((value, name) => headers.set(name, value))
  return headers
}

async function readBody(response: Response): Promise<{ body: unknown; isJson: boolean }> {
  const text = await response.text()
  if (!text) return { body: undefined, isJson: true }
  try {
    return { body: JSON.parse(text), isJson: true }
  } catch {
    return { body: text, isJson: false }
  }
}

function warnAboutKeyInBrowser({ apiKey }: ClientOptions): void {
  if (!apiKey || typeof window === 'undefined' || typeof document === 'undefined') return
  console.warn(
    '[lontar] `apiKey` is set in a browser, where anyone can read it. Use the session cookie instead.',
  )
}

export function createSend(client: ClientOptions): Send {
  warnAboutKeyInBrowser(client)
  const base = client.url.replace(/\/+$/, '')

  return async <T>(path: string, options: SendOptions = {}): Promise<T> => {
    const url = `${base}${path}${toQueryString(options.query)}`
    const init: RequestInit = {
      ...(client.credentials ? { credentials: client.credentials } : {}),
      ...options.fetchOptions,
      method: options.method ?? 'GET',
      headers: await resolveHeaders(client, options),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.body === undefined
        ? {}
        : { body: isForm(options.body) ? options.body : JSON.stringify(options.body) }),
    }
    // Looked up for each call: frameworks replace the global `fetch`.
    const response = await (client.fetch ? client.fetch(url, init) : fetch(url, init))
    const { body, isJson } = await readBody(response)
    if (!response.ok) throw toApiError(response, body)
    if (!isJson) {
      const message = `${url} did not answer with JSON. Check the \`url\` of the client.`
      throw new LontarApiError(message, { status: response.status, body })
    }
    return body as T
  }
}
