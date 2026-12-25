import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateTypes } from '@lontar/cli'
import {
  createApiKey,
  createLontar,
  createUserWithCredential,
  type DatabaseAdapter,
} from '@lontar/core'
import { isMySqlAvailable, mysqlAdapter, setupTestDatabase as setupMySql } from '@lontar/db-mysql'
import {
  isPostgresAvailable,
  postgresAdapter,
  setupTestDatabase as setupPostgres,
} from '@lontar/db-postgres'
import { findDrizzleKitBin } from '@lontar/db-test-suite'
import { createTestConfig } from './__fixtures__/config'
import type { Config } from './__fixtures__/lontar-types'
import { createClient, LontarApiError, type LontarClient } from './index'

const databases = [
  {
    dialect: 'mysql',
    available: await isMySqlAvailable(),
    setup: setupMySql,
    adapter: (url: string): DatabaseAdapter => mysqlAdapter({ url }),
  },
  {
    dialect: 'postgresql',
    available: await isPostgresAvailable(),
    setup: setupPostgres,
    adapter: (url: string): DatabaseAdapter => postgresAdapter({ url }),
  },
]

if (process.env.CI && databases.some((database) => !database.available)) {
  throw new Error('A database is not reachable in CI. Integration tests cannot run.')
}

const withoutFormatting = (source: string) => source.replace(/[\s;,'"|()]+/g, '')

describe('the generated types in __fixtures__', () => {
  it('match the config next to them', () => {
    const file = path.join(import.meta.dirname, '__fixtures__/lontar-types.ts')
    const expected = generateTypes(createTestConfig(mysqlAdapter({ url: 'mysql://localhost/x' })), {
      client: true,
    })
    expect(withoutFormatting(fs.readFileSync(file, 'utf-8'))).toBe(withoutFormatting(expected))
  })
})

describe.each(databases.filter((database) => database.available))(
  '@lontar/client against a real API on $dialect',
  ({ dialect, setup, adapter: createAdapter }) => {
    let testDb: Awaited<ReturnType<typeof setup>>
    let adapter: DatabaseAdapter
    let tempDir: string
    let client: LontarClient<Config>
    let visitor: LontarClient<Config>

    beforeAll(async () => {
      testDb = await setup()
      adapter = createAdapter(testDb.url)
      const config = createTestConfig(adapter)
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `lontar-client-${dialect}-`))
      const schemaFile = path.join(tempDir, 'schema.ts')
      const migrationsDir = path.join(tempDir, 'migrations')
      fs.writeFileSync(schemaFile, adapter.toSchemaFile(config), 'utf-8')
      const args = ['--dialect', dialect, '--schema', schemaFile, '--out', migrationsDir]
      execFileSync(process.execPath, [findDrizzleKitBin(), 'generate', ...args])
      await adapter.migrate({ migrationsDir })

      const app = createLontar(config, { baseURL: 'http://localhost:3000' })
      const user = await createUserWithCredential(app.auth, {
        email: 'admin@example.com',
        password: 'password-123',
        name: 'Admin',
        role: 'admin',
      })
      const { key } = await createApiKey(app.auth, { userId: user.id, name: 'Client' })
      const options = {
        url: 'http://localhost:3000/api',
        fetch: (url: string, init: RequestInit) => Promise.resolve(app.request(url, init)),
      }
      client = createClient<Config>({ ...options, apiKey: key })
      visitor = createClient<Config>(options)
    }, 30_000)

    afterAll(async () => {
      await (adapter as DatabaseAdapter & { close?: () => Promise<void> }).close?.()
      await testDb.teardown()
      fs.rmSync(tempDir, { recursive: true, force: true })
    })

    it('creates, reads, updates and deletes documents', async () => {
      const author = await client.create('authors', { name: 'Ann' })
      const created = await client.create(
        'blog-posts',
        { title: 'Hello', author: author.id, links: [{ id: 'a', url: 'https://example.com' }] },
        { draft: true, depth: 1 },
      )
      expect(created).toMatchObject({ _status: 'draft', author: { name: 'Ann' } })

      expect(await client.findByID('blog-posts', created.id)).toBeNull()
      const draft = await client.findByID('blog-posts', created.id, { draft: true })
      expect(draft?.author).toBe(author.id)

      const updated = await client.update('blog-posts', created.id, { views: 3 }, { draft: true })
      expect(updated).toMatchObject({ title: 'Hello', views: 3 })
      expect(await client.delete('blog-posts', created.id)).toMatchObject({ id: created.id })
      expect(await client.findByID('blog-posts', created.id, { draft: true })).toBeNull()
    })

    it('filters, sorts and pages', async () => {
      const author = await client.create('authors', { name: 'Bob & Co' })
      for (const [views, title] of ['One', 'Two', 'Three'].entries()) {
        const date = new Date(Date.UTC(2026, views, 1)).toISOString()
        await client.create('blog-posts', {
          title,
          views,
          date,
          author: author.id,
          seo: { description: `About ${title}` },
        })
      }
      const titles = async (options: Parameters<typeof client.find<'blog-posts', object>>[1]) =>
        (await client.find('blog-posts', options)).docs.map((doc) => doc.title)

      expect(await titles({ sort: '-views' })).toEqual(['Three', 'Two', 'One'])
      expect(await titles({ sort: 'views', limit: 2, page: 2 })).toEqual(['Three'])
      expect(await titles({ where: { author: { equals: author.id }, views: 1 } })).toEqual(['Two'])
      expect(
        await titles({
          sort: 'views',
          where: { or: [{ title: { in: ['One'] } }, { 'seo.description': { contains: 'Thr' } }] },
        }),
      ).toEqual(['One', 'Three'])
      const february = new Date(Date.UTC(2026, 1, 1))
      expect(await titles({ where: { date: { greater_than: february } } })).toEqual(['Three'])
    })

    it('reads and writes locales', async () => {
      const { id } = await client.create('blog-posts', { title: 'Hi' })
      expect(await client.findByID('blog-posts', id, { locale: 'id' })).toMatchObject({
        title: 'Hi',
      })
      const strict = { locale: 'id', fallbackLocale: false } as const
      expect((await client.findByID('blog-posts', id, strict))?.title).toBeNull()
      await client.update('blog-posts', id, { title: 'Hai' }, { locale: 'id' })
      const all = await client.findByID('blog-posts', id, { locale: 'all' })
      expect(all?.title).toEqual({ en: 'Hi', id: 'Hai' })
    })

    it('reads and writes globals', async () => {
      await client.updateGlobal('site-settings', { siteName: 'Lontar' })
      expect(await visitor.findGlobal('site-settings')).toMatchObject({ siteName: 'Lontar' })
    })

    it('throws the errors of the API', async () => {
      const failure = (promise: Promise<unknown>) =>
        promise.catch((error: unknown) => error) as Promise<LontarApiError>

      const invalid = await failure(client.create('blog-posts', { title: 'x'.repeat(21) }))
      expect(invalid).toBeInstanceOf(LontarApiError)
      expect(invalid.status).toBe(400)
      expect(invalid.issues.map((issue) => issue.path)).toEqual(['title'])

      const query = await failure(client.find('blog-posts', { sort: 'nope' }))
      expect(query).toMatchObject({ status: 400, issues: [{ path: 'nope' }] })

      expect(await failure(visitor.create('authors', { name: 'Eve' }))).toMatchObject({
        status: 401,
        message: 'Unauthorized',
      })
      expect(await failure(client.update('authors', 999, { name: 'x' }))).toMatchObject({
        status: 404,
      })
    })
  },
)
