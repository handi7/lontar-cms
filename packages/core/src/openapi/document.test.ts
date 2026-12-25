import { Validator } from '@seriousme/openapi-schema-validator'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fakeAdapter } from '../__fixtures__/posts'
import {
  block,
  collection,
  createLontar,
  defineConfig,
  fields as f,
  global,
  toOpenApiDocument,
  type Config,
  type Endpoint,
  type OpenApiDocument,
} from '../index'
import type { JsonSchema } from './types'

const open = { read: () => true, create: () => true, update: () => true, delete: () => true }

const handler: Endpoint['handler'] = (c) => c.json({})
const category = z.object({
  name: z.string(),
  get children() {
    return z.array(category)
  },
})

const posts = collection({
  slug: 'posts',
  endpoints: [
    {
      name: 'approve-post',
      method: 'post',
      path: '/:id/approve',
      apiKey: true,
      rateLimit: { window: 60, max: 5 },
      openapi: {
        summary: 'Approve a post',
        description: 'Tells the author.',
        query: z.object({ notify: z.boolean().optional(), reason: z.string() }),
        body: z.object({ note: z.string().max(500), at: z.date().optional() }),
        response: z.object({ approved: z.boolean() }),
      },
      handler,
    },
    { name: 'undo', method: 'delete', path: '/:id/approve', handler },
  ],
  versions: { drafts: true },
  access: open,
  pagination: { defaultLimit: 25, maxLimit: 50 },
  fields: {
    title: f.text({ required: true, maxLength: 120, label: 'Headline' }),
    kind: f.select({ options: ['news', { label: 'Guide', value: 'guide' }] }),
    level: f.radio({ options: ['low', 'high'], required: true }),
    tags: f.text({ hasMany: true }),
    views: f.number({ integer: true, min: 0 }),
    date: f.date({ required: true }),
    place: f.point(),
    extra: f.json(),
    secret: f.text({ required: true, access: { read: ({ user }) => user?.role === 'admin' } }),
    source: f.text({ required: true, admin: { condition: { kind: { equals: 'news' } } } }),
    author: f.relationship({ relationTo: 'blog-authors' }),
    related: f.relationship({ relationTo: ['posts', 'blog-authors'], hasMany: true }),
    cover: f.upload({ relationTo: 'media' }),
    seo: f.group({ fields: { description: f.text({ required: true }) } }),
    line: f.row({ fields: { note: f.textarea({ maxLength: 10 }) } }),
    links: f.array({ fields: { url: f.text({ required: true }) } }),
    body: f.blocks({
      blocks: [
        block({ slug: 'quote', fields: { text: f.text({ required: true }) } }),
        block({ slug: 'break', fields: {} }),
      ],
    }),
  },
})
const authors = collection({
  slug: 'blog-authors',
  labels: { singular: 'Author' },
  access: open,
  fields: { name: f.text(), posts: f.join({ collection: 'posts', on: 'author' }) },
})
const media = collection({
  slug: 'media',
  access: open,
  upload: { sizes: { thumb: { width: 100 } } },
  fields: { alt: f.text({ required: true }) },
})
const settings = global({
  slug: 'site-settings',
  endpoints: [{ name: 'reset', method: 'post', path: '/reset', handler }],
  versions: { drafts: true },
  fields: { siteName: f.text({ required: true }) },
})
const footer = global({ slug: 'footer', fields: { text: f.text() } })

const storage = {
  name: 'test',
  upload: () => Promise.resolve(),
  delete: () => Promise.resolve(),
  read: () => Promise.resolve(null),
  getURL: ({ filename }: { filename: string }) => filename,
} as unknown as Config['storage']

const config = defineConfig({
  secret: 'a-very-long-secret-key-that-is-at-least-32-chars-long!',
  db: fakeAdapter,
  storage,
  localization: { locales: ['en', 'id'], defaultLocale: 'en' },
  collections: [posts, authors, media],
  globals: [settings, footer],
  endpoints: [
    {
      name: 'tree',
      method: 'get',
      path: '/tree/:kind',
      access: () => true,
      openapi: { response: category },
      handler,
    },
    {
      name: 'plain',
      method: 'put',
      path: '/plain',
      openapi: { body: { type: 'object', properties: { a: { type: 'string' } } } },
      handler,
    },
    { name: 'internal', method: 'get', path: '/internal', openapi: false, handler },
  ],
})
const document = toOpenApiDocument(config)

/** Compiles one schema of the document, so that values can be checked against it. */
function validatorOf(doc: OpenApiDocument, name: string) {
  const ajv = new Ajv2020({ strict: false, formats: { 'date-time': true, email: true } })
  ajv.addSchema({ ...doc, $id: 'https://test/' })
  return ajv.getSchema(`https://test/#/components/schemas/${name}`)!
}

const schema = (name: string) =>
  document.components.schemas[name] as JsonSchema & {
    properties: Record<string, JsonSchema>
    required?: string[]
  }

const validPost = { title: 'Hi', level: 'low', date: '2026-01-01', secret: 'x' }

describe('toOpenApiDocument', () => {
  it('is a valid OpenAPI 3.1 document', async () => {
    const validator = new Validator()
    const result = await validator.validate(structuredClone(document) as never)
    expect(result.errors).toBeUndefined()
    expect(result.valid).toBe(true)
    expect(validator.version).toBe('3.1')
  })

  it('has only references that resolve, and unique operation IDs', () => {
    const refs = new Set(
      [...JSON.stringify(document).matchAll(/"\$ref":"#\/([^"]+)"/g)].map((match) => match[1]!),
    )
    for (const ref of refs) {
      const target = ref
        .split('/')
        .reduce<unknown>((value, key) => (value as Record<string, unknown>)?.[key], document)
      expect(target, ref).toBeDefined()
    }
    const ids = Object.values(document.paths).flatMap((path) =>
      Object.values(path).map((operation) => operation.operationId),
    )
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(
      expect.arrayContaining([
        'posts_find',
        'posts_findByID',
        'blogAuthors_create',
        'media_getFile',
        'globals_siteSettings_publish',
        'auth_signIn',
      ]),
    )
  })

  it('is plain JSON and the same on every call', () => {
    expect(JSON.parse(JSON.stringify(document))).toEqual(document)
    expect(JSON.stringify(toOpenApiDocument(config))).toBe(JSON.stringify(document))
    expect(JSON.stringify(document)).not.toContain(config.secret)
  })

  it('names the schemas like the generated types', () => {
    expect(Object.keys(document.components.schemas).slice(0, 8)).toEqual([
      'Post',
      'PostInput',
      'PostUpdate',
      'Author',
      'AuthorInput',
      'AuthorUpdate',
      'Media',
      'MediaUpdate',
    ])
    expect(schema('SiteSettings').properties.siteName).toBeDefined()
  })

  it('keeps the name of a collection that is called like a shared schema', () => {
    const users = collection({ slug: 'users', fields: { nickname: f.text() } })
    const doc = toOpenApiDocument({ ...config, collections: [users], globals: [] })
    expect(doc.components.schemas.User).toHaveProperty('properties.nickname')
    expect(doc.components.schemas.LontarUser).toHaveProperty('properties.email')
  })

  describe('request schemas', () => {
    it('carry the limits that the server validates', () => {
      expect(schema('PostInput').properties.title).toMatchObject({ maxLength: 120 })
      const accepts = validatorOf(document, 'PostInput')
      expect(accepts(validPost)).toBe(true)
      expect(accepts({ ...validPost, title: 'x'.repeat(121) })).toBe(false)
      expect(accepts({ ...validPost, level: 'other' })).toBe(false)
      expect(accepts({ ...validPost, views: -1 })).toBe(false)
      expect(accepts({ ...validPost, date: 5 })).toBe(false)
      expect(accepts({ ...validPost, body: [{ blockType: 'quote', text: 'a' }] })).toBe(true)
      expect(accepts({ ...validPost, body: [{ blockType: 'nope' }] })).toBe(false)
    })

    it('do not require a conditional field, but describe it', () => {
      expect(schema('PostInput').required).toEqual(['title', 'level', 'date', 'secret'])
      expect(schema('PostInput').properties.source).toEqual({
        anyOf: [{ type: 'string', maxLength: 255 }, { type: 'null' }],
      })
    })

    it('require nothing for an update', () => {
      expect(schema('PostUpdate').required).toBeUndefined()
      expect(validatorOf(document, 'PostUpdate')({})).toBe(true)
    })

    it('leave out join fields and move up the fields of layouts', () => {
      expect(schema('AuthorInput').properties).not.toHaveProperty('posts')
      expect(schema('PostInput').properties).not.toHaveProperty('line')
      expect(schema('PostInput').properties).toHaveProperty('note')
    })

    it('describe an upload as multipart', () => {
      const body = document.paths['/media']!.post!.requestBody!
      expect(Object.keys(body.content)).toEqual(['multipart/form-data'])
      expect(body.content['multipart/form-data']!.schema).toMatchObject({
        properties: { file: { format: 'binary' } },
        required: ['file', 'alt'],
      })
      const update = document.paths['/media/{id}']!.patch!.requestBody!
      expect(Object.keys(update.content)).toEqual(['application/json', 'multipart/form-data'])
    })
  })

  describe('response schemas', () => {
    it('make fields with read access or a condition optional', () => {
      expect(schema('Post').required).toEqual([
        'id',
        '_status',
        'createdAt',
        'updatedAt',
        'title',
        'level',
        'date',
      ])
    })

    it('describe a relationship as an ID or the document', () => {
      expect(schema('Post').properties.author).toEqual({
        anyOf: [{ type: 'integer' }, { $ref: '#/components/schemas/Author' }, { type: 'null' }],
      })
      expect(schema('Author').properties.posts).toMatchObject({
        properties: { docs: { items: { $ref: '#/components/schemas/Post' } } },
        readOnly: true,
      })
    })

    it('use the label as title and leave limits out', () => {
      expect(schema('Post').properties.title).toEqual({ title: 'Headline', type: 'string' })
    })
  })

  describe('operations', () => {
    const parameterNames = (path: string, method: 'get' | 'post' | 'patch' = 'get') =>
      document.paths[path]![method]!.parameters!.map((parameter) =>
        '$ref' in parameter ? parameter.$ref.split('/').at(-1) : parameter.name,
      )

    it('list only what a collection supports', () => {
      expect(parameterNames('/posts')).toContain('draft')
      expect(parameterNames('/blog-authors')).not.toContain('draft')
      expect(document.paths).toHaveProperty(['/posts/{id}/publish'])
      expect(document.paths).not.toHaveProperty(['/blog-authors/{id}/publish'])
      expect(document.paths).not.toHaveProperty(['/blog-authors/{id}/versions'])
      expect(document.paths).not.toHaveProperty(['/posts/file/{filename}'])
      expect(document.paths).not.toHaveProperty(['/globals/footer/versions'])
    })

    it('list the locales only when localization is on', () => {
      expect(document.components.parameters.locale!.schema).toMatchObject({
        enum: ['en', 'id', 'all'],
        default: 'en',
      })
      const plain = toOpenApiDocument({ ...config, localization: undefined })
      expect(plain.components.parameters).not.toHaveProperty('locale')
      expect(JSON.stringify(plain.paths)).not.toContain('parameters/locale')
    })

    it('use the pagination of the collection', () => {
      const limit = document.paths['/posts']!.get!.parameters!.at(-1)
      expect(limit).toMatchObject({ name: 'limit', schema: { default: 25 } })
    })

    it('allow a request without credentials, because access rules decide', () => {
      expect(document.paths['/posts']!.get!.security).toEqual([{ session: [] }, { apiKey: [] }, {}])
    })
  })

  describe('custom endpoints', () => {
    it('are described with their Zod schemas', () => {
      expect(document.paths['/posts/{id}/approve']!.post).toEqual({
        operationId: 'posts_endpoint_approvePost',
        summary: 'Approve a post',
        description: 'Tells the author.',
        tags: ['posts'],
        security: [{ session: [] }, { apiKey: [] }],
        parameters: [
          { $ref: '#/components/parameters/id' },
          { name: 'notify', in: 'query', schema: { type: 'boolean' } },
          { name: 'reason', in: 'query', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  note: { type: 'string', maxLength: 500 },
                  at: { type: 'string', format: 'date-time' },
                },
                required: ['note'],
              },
            },
          },
        },
        responses: {
          200: {
            description: 'The result.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { approved: { type: 'boolean' } },
                  required: ['approved'],
                  additionalProperties: false,
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      })
    })

    it('are listed without a description, next to other methods of the path', () => {
      const undo = document.paths['/posts/{id}/approve']!.delete
      expect(undo).toMatchObject({ operationId: 'posts_endpoint_undo', summary: 'undo' })
      expect(undo!.responses['200']).toEqual({ description: 'Whatever the endpoint returns.' })
      expect(document.paths['/globals/site-settings/reset']!.post).toMatchObject({
        operationId: 'globals_siteSettings_endpoint_reset',
        security: [{ session: [] }],
      })
    })

    it('can accept anyone when they have an access function, and take JSON Schema', () => {
      const tree = document.paths['/tree/{kind}']!.get!
      expect(tree.security).toEqual([{ session: [] }, {}])
      expect(tree.parameters).toEqual([
        { name: 'kind', in: 'path', required: true, schema: { type: 'string' } },
      ])
      expect(tree.tags).toEqual(['endpoints'])
      expect(document.paths['/plain']!.put!.requestBody!.content).toEqual({
        'application/json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
      })
    })

    it('keep a schema that refers to itself valid', () => {
      const accepts = validatorOf(document, 'EndpointTreeResponse')
      expect(accepts({ name: 'a', children: [{ name: 'b', children: [] }] })).toBe(true)
      expect(accepts({ name: 'a', children: [{ name: 1, children: [] }] })).toBe(false)
    })

    it('are left out with `openapi: false`', () => {
      expect(document.paths).not.toHaveProperty(['/internal'])
    })

    it('report a description that is not valid', () => {
      const define = (endpoint: object) => () =>
        defineConfig({
          ...config,
          endpoints: [{ name: 'x', method: 'post', path: '/x', handler, ...endpoint }],
        })
      const where = 'endpoints.x.openapi'
      const paths = (endpoint: object): string[] => {
        try {
          define(endpoint)()
          return []
        } catch (error) {
          return (error as { details: { path: string }[] }).details.map((detail) => detail.path)
        }
      }
      expect(paths({ openapi: true })).toEqual([where])
      expect(paths({ openapi: { summary: 1 } })).toEqual([`${where}.summary`])
      expect(paths({ openapi: { body: 'x' } })).toEqual([`${where}.body`])
      expect(paths({ openapi: { response: { _def: {} } } })).toEqual([`${where}.response`])
      expect(paths({ openapi: { query: z.string() } })).toEqual([`${where}.query`])
      expect(paths({ method: 'get', openapi: { body: z.object({}) } })).toEqual([`${where}.body`])
      expect(paths({ openapi: { query: z.object({}), body: { type: 'object' } } })).toEqual([])
    })
  })

  it('uses the info of the config and the address of the app', () => {
    const doc = toOpenApiDocument(
      { ...config, openapi: { info: { title: 'Acme API', version: '2.1.0' } } },
      { basePath: '/cms', baseURL: 'https://example.com/' },
    )
    expect(doc.info).toMatchObject({ title: 'Acme API', version: '2.1.0' })
    expect(doc.servers).toEqual([{ url: 'https://example.com/cms' }, { url: '/cms' }])
    expect(document.info).toMatchObject({ title: 'Lontar API', version: '1.0.0' })
    expect(document.servers).toEqual([{ url: '/api' }])
  })

  it('describes every public route the server registers', () => {
    // Routes that serve the admin, and aliases. A new route belongs here or in the document.
    const undocumented = [
      'ALL /*',
      'ALL /auth/*',
      'ALL /auth/admin/*',
      'GET /_lontar/openapi.json',
      'POST /globals/:slug',
      'GET /internal', // `openapi: false`
    ]
    const isInternal = (route: string) =>
      undocumented.includes(route) ||
      (/ \/_lontar\//.test(route) && route !== 'GET /_lontar/me') ||
      / \/auth\//.test(route)

    const registered = createLontar(config)
      .routes.map(({ method, path }) => `${method} ${path.replace(/^\/api/, '')}`)
      .filter((route) => !isInternal(route))
    const documented = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    )

    // The server registers one route with a parameter where the document lists each slug.
    const matches = (route: string, operation: string) => {
      const pattern = route
        .replace(/:\w+\{[^}]*\}/g, ':param')
        .replace(/:(\w+)/g, '[^/]+')
        .replace(/\*/g, '.*')
      return new RegExp(`^${pattern}$`).test(operation)
    }
    const missing = [...new Set(registered)].filter(
      (route) => !documented.some((operation) => matches(route, operation)),
    )
    expect(missing).toEqual([])

    const unknown = documented.filter(
      (operation) =>
        !operation.includes(' /auth/') &&
        operation !== 'GET /_lontar/me' &&
        !registered.some((route) => matches(route, operation)),
    )
    expect(unknown).toEqual([])
  })
})

describe('GET /_lontar/openapi.json', () => {
  const request = (openapi?: Config['openapi'], basePath?: string) =>
    createLontar({ ...config, openapi }, { basePath }).request(
      `${basePath ?? '/api'}/_lontar/openapi.json`,
    )

  it('needs a user unless the config makes it public', async () => {
    expect((await request()).status).toBe(401)
    expect((await request({ access: () => false })).status).toBe(401)

    const response = await request({ access: () => true }, '/cms')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ openapi: '3.1.0', servers: [{ url: '/cms' }] })
  })

  it('is not there when the config turns it off', async () => {
    expect((await request(false)).status).toBe(404)
  })
})

describe('openapi in the config', () => {
  it('reports the path of an option with the wrong type', () => {
    const define = (openapi: unknown) => () =>
      defineConfig({ ...config, openapi: openapi as Config['openapi'] })
    expect(define(true)).toThrow('`openapi` must be an object or `false`')
    expect(define({ info: 'x' })).toThrow('`openapi.info` must be an object')
    expect(define({ info: { version: 2 } })).toThrow('`openapi.info.version` must be a string')
    expect(define({ access: true })).toThrow('`openapi.access` must be a function')
    expect(define(false)).not.toThrow()
  })
})
