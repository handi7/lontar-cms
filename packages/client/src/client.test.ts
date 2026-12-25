import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient, LontarApiError, type ClientOptions } from './index'

/** A client whose requests all get the same answer. */
function setup(answer: () => Response, options: Partial<ClientOptions> = {}) {
  const fetch = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(answer()))
  const client = createClient({ url: 'https://example.com/api/', fetch, ...options })
  const last = () => {
    const [url, init] = fetch.mock.lastCall!
    return { url: new URL(url), init, headers: new Headers(init.headers) }
  }
  return { client, last }
}
const json = (body: unknown, init?: ResponseInit) => () => Response.json(body, init)
const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(LontarApiError)
  return error as LontarApiError
}

afterEach(() => vi.unstubAllGlobals())

describe('requests', () => {
  it('encodes the options of find', async () => {
    const { client, last } = setup(json({ docs: [] }))
    const where = { or: [{ title: { contains: 'a&b' } }, { 'seo.title': { in: ['x', 'y'] } }] }
    await client.find('posts', {
      where,
      sort: '-date',
      limit: 5,
      page: 2,
      depth: 1,
      draft: true,
      locale: 'id',
      fallbackLocale: false,
    })
    const { url, init } = last()
    expect(url.pathname).toBe('/api/posts')
    const { where: sentWhere, ...query } = Object.fromEntries(url.searchParams)
    expect(JSON.parse(sentWhere!)).toEqual(where)
    expect(query).toEqual({
      sort: '-date',
      limit: '5',
      page: '2',
      depth: '1',
      draft: 'true',
      locale: 'id',
      fallbackLocale: 'none',
    })
    expect(init).toMatchObject({ method: 'GET' })
    expect(init).not.toHaveProperty('body')
  })

  it('sends dates in a filter as ISO 8601', async () => {
    const { client, last } = setup(json({ docs: [] }))
    await client.find('posts', { where: { date: { less_than: new Date(0) } } })
    expect(last().url.searchParams.get('where')).toBe(
      '{"date":{"less_than":"1970-01-01T00:00:00.000Z"}}',
    )
  })

  it.each([
    ['POST', '/api/posts', (c: ReturnType<typeof setup>['client']) => c.create('posts', { a: 1 })],
    ['PATCH', '/api/posts/3', (c) => c.update('posts', 3, { a: 1 })],
    ['PATCH', '/api/globals/site', (c) => c.updateGlobal('site', { a: 1 })],
  ])('sends the data of a %s to %s as JSON', async (method, path, call) => {
    const { client, last } = setup(json({ id: 1 }))
    expect(await call(client)).toEqual({ id: 1 })
    const { url, init, headers } = last()
    expect([init.method, url.pathname + url.search, init.body]).toEqual([method, path, '{"a":1}'])
    expect(headers.get('Content-Type')).toBe('application/json')
  })

  it('sends no body and no content type when there is no data', async () => {
    const { client, last } = setup(json({ id: 1 }))
    await client.delete('posts', 'a/b')
    expect(last().url.pathname).toBe('/api/posts/a%2Fb')
    expect(last().init).toMatchObject({ method: 'DELETE' })
    expect(last().headers.has('Content-Type')).toBe(false)
  })

  it('merges headers, and passes on the options for fetch', async () => {
    const headers = vi.fn(() => Promise.resolve({ Cookie: 'a=1', 'x-shared': '1' }))
    const { client, last } = setup(json({ docs: [] }), {
      apiKey: 'key',
      headers,
      credentials: 'include',
    })
    const { signal } = new AbortController()
    await client.find('posts', {
      signal,
      headers: { 'X-Shared': '2' },
      fetchOptions: { cache: 'no-store' },
    })
    expect(Object.fromEntries(last().headers)).toEqual({
      cookie: 'a=1',
      'x-shared': '2',
      'x-api-key': 'key',
    })
    expect(last().init).toMatchObject({ signal, cache: 'no-store', credentials: 'include' })
    await client.find('posts')
    expect(headers).toHaveBeenCalledTimes(2)
  })

  it('uses the global fetch of the moment, and a relative url', async () => {
    const client = createClient({ url: '/api' })
    const replaced = vi.fn(() => Promise.resolve(Response.json({ docs: [] })))
    vi.stubGlobal('fetch', replaced)
    await client.find('posts')
    expect(replaced).toHaveBeenCalledWith('/api/posts', expect.anything())
  })

  it('warns about an API key in a browser', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    createClient({ url: '/api', apiKey: 'key' })
    expect(warn).not.toHaveBeenCalled()
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {})
    createClient({ url: '/api' })
    expect(warn).not.toHaveBeenCalled()
    createClient({ url: '/api', apiKey: 'key' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('`apiKey` is set in a browser'))
    warn.mockRestore()
  })
})

describe('errors', () => {
  it('have the status, the message and the issues', async () => {
    const body = {
      error: 'Validation failed',
      message: 'Too long',
      issues: [
        { path: ['links', 0, 'url'], message: 'Required', code: 'invalid_type' },
        { path: 'sort', message: 'Unknown field' },
      ],
    }
    const { client } = setup(json(body, { status: 400 }))
    const error = await failure(client.create('posts', {}))
    expect(error).toMatchObject({ name: 'LontarApiError', status: 400, message: 'Too long', body })
    expect(error.issues).toEqual([
      { path: 'links.0.url', message: 'Required' },
      { path: 'sort', message: 'Unknown field' },
    ])
  })

  it('have the time to wait', async () => {
    const limited = (value: string) =>
      setup(json({ error: 'Slow down' }, { status: 429, headers: { 'Retry-After': value } }))
    const error = await failure(limited('30').client.find('posts'))
    expect(error).toMatchObject({ message: 'Slow down', retryAfter: 30 })
    const date = new Date(Date.now() + 60_000).toUTCString()
    const { retryAfter } = await failure(limited(date).client.find('posts'))
    expect(retryAfter).toBeGreaterThan(55)
    expect(retryAfter).toBeLessThanOrEqual(60)
  })

  it('turn only a missing document into null', async () => {
    const missing = setup(json({ error: 'Document with ID 9 not found' }, { status: 404 }))
    expect(await missing.client.findByID('posts', 9)).toBeNull()
    expect((await failure(missing.client.delete('posts', 9))).status).toBe(404)

    const wrongAddress = setup(() => new Response('<h1>Not found</h1>', { status: 404 }))
    const error = await failure(wrongAddress.client.findByID('posts', 9))
    expect(error).toMatchObject({ message: 'Request failed with 404', body: '<h1>Not found</h1>' })
  })

  it('explain an answer that is not JSON', async () => {
    const { client } = setup(() => new Response('<html>'))
    const error = await failure(client.find('posts'))
    expect(error.message).toContain('did not answer with JSON. Check the `url`')
  })

  it('leave a network failure as it is', async () => {
    const reason = new TypeError('fetch failed')
    const client = createClient({ url: '/api', fetch: () => Promise.reject(reason) })
    await expect(client.find('posts')).rejects.toBe(reason)
  })
})
