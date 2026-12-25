import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  block,
  collection,
  createLontar,
  createUserWithCredential,
  defineConfig,
  fields as f,
  global,
  toOpenApiDocument,
  type Config,
  type DatabaseAdapter,
  type OpenApiDocument,
  type StorageAdapter,
} from '@lontar/core'
import { findDrizzleKitBin } from './drizzle-kit'
import type { ConformanceSuiteContext, TestDatabaseHandle } from './types'

// ADR 0034 (#558): what the server answers must match the OpenAPI document, on every adapter.

const open = { read: () => true, create: () => true, update: () => true, delete: () => true }

const authors = collection({
  slug: 'authors',
  access: open,
  fields: {
    name: f.text({ required: true }),
    posts: f.join({ collection: 'posts', on: 'author' }),
  },
})
const media = collection({
  slug: 'media',
  access: open,
  upload: { sizes: { thumb: { width: 10 } } },
  fields: { alt: f.text({ required: true }) },
})
const posts = collection({
  slug: 'posts',
  access: open,
  versions: { drafts: true },
  fields: {
    title: f.text({ required: true, localized: true }),
    tags: f.text({ hasMany: true }),
    scores: f.number({ hasMany: true }),
    views: f.number({ integer: true }),
    rating: f.number(),
    intro: f.textarea(),
    snippet: f.code({ language: 'json' }),
    email: f.email(),
    slug: f.slug({ from: 'title' }),
    featured: f.checkbox(),
    kind: f.select({ options: ['news', 'guide'] }),
    level: f.radio({ options: ['low', 'high'] }),
    date: f.date(),
    content: f.richText(),
    extra: f.json(),
    place: f.point(),
    source: f.text({ required: true, admin: { condition: { kind: { equals: 'news' } } } }),
    hidden: f.text({ required: true, access: { read: () => false } }),
    author: f.relationship({ relationTo: 'authors' }),
    related: f.relationship({ relationTo: 'posts', hasMany: true }),
    mixed: f.relationship({ relationTo: ['posts', 'authors'], hasMany: true }),
    cover: f.upload({ relationTo: 'media' }),
    seo: f.group({
      fields: { description: f.text(), author: f.relationship({ relationTo: 'authors' }) },
    }),
    line: f.row({ fields: { note: f.text() } }),
    links: f.array({ fields: { url: f.text({ required: true }) } }),
    body: f.blocks({
      blocks: [
        block({ slug: 'quote', fields: { text: f.text({ required: true }) } }),
        block({ slug: 'person', fields: { author: f.relationship({ relationTo: 'authors' }) } }),
      ],
    }),
  },
})
const settings = global({
  slug: 'site-settings',
  access: { read: () => true, update: () => true },
  versions: { drafts: true },
  fields: {
    siteName: f.text({ required: true }),
    featured: f.relationship({ relationTo: 'posts' }),
  },
})

const fullPost = {
  title: 'Hello',
  tags: ['a', 'b'],
  scores: [1, 2.5],
  views: 3,
  rating: 4.5,
  intro: 'Intro',
  snippet: '{}',
  email: 'a@example.com',
  slug: 'hello',
  featured: true,
  kind: 'guide',
  level: 'high',
  date: '2026-01-02T03:04:05.000Z',
  content: { type: 'doc', content: [] },
  extra: { any: ['thing', 1, null] },
  place: [106.8, -6.2],
  hidden: 'secret',
  author: 1,
  related: [1],
  mixed: [
    { relationTo: 'posts', value: 1 },
    { relationTo: 'authors', value: 1 },
  ],
  cover: 1,
  seo: { description: 'About', author: 1 },
  note: 'Note',
  links: [{ url: 'https://example.com' }],
  body: [
    { blockType: 'quote', text: 'Q' },
    { blockType: 'person', author: 1 },
  ],
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

/** Forbids properties that a schema does not list, so an undocumented one fails the test. */
function strict(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strict)
  if (typeof value !== 'object' || value === null) return value
  const result = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, strict(v)]))
  const isObject = ([] as unknown[]).concat(result.type).includes('object')
  if (isObject && result.properties && result.additionalProperties === undefined) {
    result.additionalProperties = false
  }
  return result
}

function memoryStorage(): StorageAdapter {
  const files = new Map<string, Buffer>()
  return {
    name: 'memory',
    upload: ({ filename, buffer }: { filename: string; buffer: Buffer }) => {
      files.set(filename, buffer)
      return Promise.resolve({ filename, url: `/files/${filename}` })
    },
    delete: (filename: string) => {
      files.delete(filename)
      return Promise.resolve()
    },
    read: (filename: string) => Promise.resolve(files.get(filename) ?? null),
  } as unknown as StorageAdapter
}

export function registerOpenApiConformanceSuite(context: ConformanceSuiteContext): void {
  describe(`${context.name}: OpenAPI document (integration)`, () => {
    let testDb: TestDatabaseHandle
    let adapter: DatabaseAdapter
    let app: ReturnType<typeof createLontar>
    let document: OpenApiDocument
    let ajv: Ajv2020
    let tempDir: string

    beforeAll(async () => {
      testDb = await context.setupTestDatabase()
      adapter = context.createAdapter(testDb.url)
      const config: Config = defineConfig({
        secret: 'a-very-long-secret-key-that-is-at-least-32-chars-long!',
        db: adapter,
        storage: memoryStorage(),
        collections: [posts, authors, media],
        globals: [settings],
        localization: { locales: ['en', 'id'], defaultLocale: 'en' },
      })

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `lontar-openapi-${context.dialect}-`))
      const schemaFile = path.join(tempDir, 'schema.ts')
      const migrationsDir = path.join(tempDir, 'migrations')
      fs.writeFileSync(schemaFile, adapter.toSchemaFile(config), 'utf-8')
      execFileSync(process.execPath, [
        findDrizzleKitBin(),
        'generate',
        '--dialect',
        context.dialect,
        '--schema',
        schemaFile,
        '--out',
        migrationsDir,
      ])
      await adapter.migrate({ migrationsDir })

      document = toOpenApiDocument(config)
      ajv = new Ajv2020({
        strict: false,
        allErrors: true,
        formats: { 'date-time': /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/ },
      })
      ajv.addSchema({ ...(strict(document) as object), $id: 'https://test/' })
      app = createLontar(config, { baseURL: 'http://localhost:3000' })
      await createUserWithCredential(app.auth as never, {
        email: 'admin@example.com',
        password: 'password-123',
        name: 'Admin',
        role: 'admin',
      })
    }, 30_000)

    afterAll(async () => {
      await (adapter as DatabaseAdapter & { close?: () => Promise<void> }).close?.()
      await testDb.teardown()
      fs.rmSync(tempDir, { recursive: true, force: true })
    })

    /** Checks a body against the schema the document gives for this operation and status. */
    function expectDocumented(
      method: 'get' | 'post' | 'patch' | 'delete',
      template: string,
      status: number,
      body: unknown,
    ) {
      const pointer = (key: string) =>
        encodeURIComponent(key.replaceAll('~', '~0').replaceAll('/', '~1'))
      const response = document.paths[template]?.[method]?.responses[String(status)]
      expect(response, `${method} ${template} lists ${status}`).toBeDefined()
      const at =
        '$ref' in response!
          ? response.$ref.slice(1)
          : `/paths/${pointer(template)}/${method}/responses/${status}`
      const ref = `https://test/#${at}/content/${pointer('application/json')}/schema`
      const validate = ajv.compile({ $ref: ref })
      validate(body)
      expect(validate.errors, `${method} ${template} ${status}`).toBeNull()
    }

    async function call(
      method: 'get' | 'post' | 'patch' | 'delete',
      template: string,
      options: {
        params?: Record<string, string | number>
        query?: string
        body?: unknown
        status?: number
        headers?: Record<string, string>
      } = {},
    ) {
      const { params = {}, query = '', body, status = 200, headers = {} } = options
      const url = template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))
      const isForm = body instanceof FormData
      const response = await app.request(`http://localhost:3000/api${url}${query}`, {
        method: method.toUpperCase(),
        headers: {
          Origin: 'http://localhost:3000',
          ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(body ? { body: isForm ? body : JSON.stringify(body) } : {}),
      })
      const json: unknown = await response.json()
      expect(response.status, JSON.stringify(json)).toBe(status)
      expectDocumented(method, template, status, json)
      return { json: json as Record<string, unknown>, response }
    }

    it('matches what collections answer', async () => {
      await call('post', '/authors', { body: { name: 'Ann' }, status: 201 })
      const form = new FormData()
      form.set('file', new File([PNG], 'dot.png', { type: 'image/png' }))
      form.set('alt', 'A dot')
      await call('post', '/media', { body: form, status: 201 })

      // The first post has nothing but the required fields: the others are null or empty.
      const minimal = { title: 'First', hidden: 'x' }
      await call('post', '/posts', { body: minimal, query: '?draft=true', status: 201 })
      await call('post', '/posts', { body: fullPost, status: 201 })
      for (const query of ['?draft=true', '?draft=true&depth=2', '?draft=true&locale=id']) {
        const { json } = await call('get', '/posts', { query })
        expect(json.docs).toHaveLength(2)
      }
      const where = encodeURIComponent(JSON.stringify({ title: { equals: 'Hello' } }))
      const { json: found } = await call('get', '/posts', { query: `?where=${where}` })
      expect(found.docs).toHaveLength(1)
      await call('get', '/posts/{id}', { params: { id: 2 }, query: '?depth=3' })
      await call('get', '/authors', { query: '?depth=1' })
      await call('get', '/media/{id}', { params: { id: 1 } })
      await call('patch', '/posts/{id}', { params: { id: 2 }, body: { title: 'Changed' } })
    })

    it('matches publishing and version history', async () => {
      const params = { id: 2 }
      await call('post', '/posts/{id}/unpublish', { params })
      await call('post', '/posts/{id}/publish', { params })
      const { json } = await call('get', '/posts/{id}/versions', { params })
      const versionId = (json.docs as { id: number }[]).at(-1)!.id
      await call('get', '/posts/{id}/versions/{versionId}', { params: { ...params, versionId } })
      await call('post', '/posts/{id}/versions/{versionId}/restore', {
        params: { ...params, versionId },
      })
    })

    it('matches globals', async () => {
      const base = '/globals/site-settings'
      await call('patch', base, { body: { siteName: 'Lontar', featured: 2 } })
      await call('get', base, { query: '?depth=1' })
      await call('post', `${base}/unpublish`)
      await call('post', `${base}/publish`)
      const { json } = await call('get', `${base}/versions`)
      const versionId = (json.docs as { id: number }[]).at(-1)!.id
      await call('get', `${base}/versions/{versionId}`, { params: { versionId } })
      await call('post', `${base}/versions/{versionId}/restore`, { params: { versionId } })
    })

    it('matches errors', async () => {
      await call('post', '/posts', { body: { views: 'many' }, status: 400 })
      await call('get', '/posts', { query: '?sort=nope', status: 400 })
      await call('get', '/posts/{id}', { params: { id: 999 }, status: 404 })
      await call('patch', '/posts/{id}', { params: { id: 999 }, body: { views: 1 }, status: 404 })
    })

    it('matches the sign-in routes', async () => {
      const credentials = { email: 'admin@example.com', password: 'password-123' }
      await call('get', '/_lontar/me')
      await call('get', '/auth/get-session')
      await call('post', '/auth/sign-in/email', {
        body: { ...credentials, password: 'not-the-password' },
        status: 401,
      })
      const { response } = await call('post', '/auth/sign-in/email', { body: credentials })
      const cookie = response.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ')
      const name = document.components.securitySchemes.session!.name as string
      expect(cookie).toContain(`${name}=`)
      const headers = { Cookie: cookie }
      const { json } = await call('get', '/_lontar/me', { headers })
      expect(json.user).toMatchObject({ email: credentials.email })
      await call('get', '/auth/get-session', { headers })

      const served = await app.request('/api/_lontar/openapi.json', { headers })
      expect(await served.json()).toMatchObject({ openapi: '3.1.0' })
      await call('post', '/auth/sign-out', { headers })
    })
  })
}
