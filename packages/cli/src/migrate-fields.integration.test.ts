import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLontar, type DocumentData, type LontarClient } from '@lontar/core'
import { isMySqlAvailable, setupTestDatabase as setupMySqlTestDb } from '@lontar/db-mysql'
import { isPostgresAvailable, setupTestDatabase as setupPostgresTestDb } from '@lontar/db-postgres'
import { migrate } from './commands/migrate'
import { migrateCreate } from './commands/migrate-create'
import { loadConfig } from './config'
import { closeDb } from './utils/db'

const MIGRATION_TEST_TIMEOUT_MS = 120_000

const DIALECTS = [
  {
    name: 'MySQL',
    adapter: 'mysqlAdapter',
    adapterPackage: '@lontar/db-mysql',
    available: await isMySqlAvailable(),
    setup: setupMySqlTestDb,
  },
  {
    name: 'PostgreSQL',
    adapter: 'postgresAdapter',
    adapterPackage: '@lontar/db-postgres',
    available: await isPostgresAvailable(),
    setup: setupPostgresTestDb,
  },
]

interface Project {
  /** Points the config at another set of `posts` fields. */
  configure(postFields: string): void
  /** Runs migrate:create and returns the SQL files it added. */
  create(): Promise<string[]>
  /** Applies the migrations that are pending. */
  migrate(): Promise<void>
  /** Runs migrate:create and migrate. */
  apply(): Promise<void>
  use<T>(run: (lontar: LontarClient) => Promise<T>): Promise<T>
  snapshotFile(): string
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function createProject(
  dialect: (typeof DIALECTS)[number],
  options: { localized?: boolean } = {},
): Promise<Project> {
  const cwd = fs.mkdtempSync(path.join(import.meta.dirname, '../.tmp-cli-test-fields-'))
  cleanups.push(() => Promise.resolve(fs.rmSync(cwd, { recursive: true, force: true })))
  const testDb = await dialect.setup()
  cleanups.push(() => testDb.teardown())

  const localization = `localization: { locales: ['en', 'id'], defaultLocale: 'en' },`
  const adapterOptions = `{ url: '${testDb.url}', ${options.localized ? localization : ''} }`
  const migrationsDir = path.join(cwd, 'migrations')
  const listSql = () =>
    fs.existsSync(migrationsDir)
      ? fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql'))
      : []

  const project: Project = {
    configure(postFields) {
      const source = `import { defineConfig, collection, fields as f } from '@lontar/core'
import { ${dialect.adapter} } from '${dialect.adapterPackage}'

export default defineConfig({
  secret: 'integration-test-secret',
  ${options.localized ? localization : ''}
  db: ${dialect.adapter}(${adapterOptions}),
  collections: [
    collection({ slug: 'authors', fields: { name: f.text() } }),
    collection({ slug: 'teams', fields: { name: f.text() } }),
    collection({ slug: 'posts', versions: { drafts: true }, fields: { ${postFields} } }),
  ],
})
`
      fs.writeFileSync(path.join(cwd, 'lontar.config.ts'), source, 'utf-8')
    },
    async create() {
      const before = new Set(listSql())
      await migrateCreate({ cwd, name: `step-${before.size}` })
      return listSql()
        .filter((file) => !before.has(file))
        .map((file) => fs.readFileSync(path.join(migrationsDir, file), 'utf-8'))
    },
    migrate: () => migrate({ cwd }),
    async apply() {
      expect(await project.create()).toHaveLength(1)
      await project.migrate()
    },
    async use(run) {
      const config = await loadConfig(cwd)
      try {
        return await run(await getLontar(config))
      } finally {
        await closeDb(config.db)
      }
    },
    snapshotFile() {
      const meta = path.join(migrationsDir, 'meta')
      const last = fs.readdirSync(meta).filter((f) => f.endsWith('_snapshot.json'))
      return fs.readFileSync(path.join(meta, last.sort().at(-1)!), 'utf-8')
    },
  }
  return project
}

const author = (value: number) => ({ relationTo: 'authors', value })
const team = (value: number) => ({ relationTo: 'teams', value })

async function seedTargets(lontar: LontarClient): Promise<void> {
  for (const name of ['One', 'Two', 'Three']) {
    await lontar.create('authors', { name })
    await lontar.create('teams', { name })
  }
}

async function read(
  lontar: LontarClient,
  id: number,
  options: { draft?: boolean; locale?: string } = {},
): Promise<DocumentData> {
  const doc = await lontar.findByID('posts', { id, depth: 0, ...options } as { id: number })
  expect(doc).not.toBeNull()
  return doc as DocumentData
}

for (const dialect of DIALECTS) {
  describe.skipIf(!dialect.available)(`field migrations on ${dialect.name} (#515)`, () => {
    it(
      'converts lists and relationships both ways, with drafts and history',
      async () => {
        const single = `
          title: f.text(),
          tags: f.text({ required: true, defaultValue: 'none' }),
          label: f.text({ defaultValue: 'plain' }),
          rating: f.number(),
          level: f.number({ integer: true }),
          seo: f.group({ fields: { keywords: f.text() } }),
          owner: f.relationship({ relationTo: 'authors' }),
          reviewer: f.relationship({ relationTo: 'authors', required: true }),
          links: f.relationship({ relationTo: 'authors', hasMany: true }),`
        const many = `
          title: f.text(),
          tags: f.text({ hasMany: true, required: true, defaultValue: ['none'] }),
          label: f.text({ hasMany: true, defaultValue: ['listed'] }),
          rating: f.number({ hasMany: true }),
          level: f.number({ hasMany: true, integer: true }),
          seo: f.group({ fields: { keywords: f.text({ hasMany: true }) } }),
          owner: f.relationship({ relationTo: ['authors', 'teams'] }),
          reviewer: f.relationship({ relationTo: ['authors', 'teams'], required: true }),
          links: f.relationship({ relationTo: ['authors', 'teams'], hasMany: true }),`

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const project = await createProject(dialect)
        project.configure(single)
        await project.apply()

        const updatedAt = await project.use(async (lontar) => {
          await seedTargets(lontar)
          await lontar.create('posts', {
            title: 'Full',
            tags: 'it\'s "quoted" é',
            rating: 4.5,
            level: 3,
            seo: { keywords: 'cms' },
            owner: 2,
            reviewer: 1,
            links: [3, 1, 2],
            _status: 'published',
          })
          await lontar.update('posts', 1, {
            data: {
              tags: 'pending',
              rating: 2,
              seo: { keywords: 'draft' },
              owner: 3,
              links: [2, 1],
            },
            draft: true,
          })
          await lontar.create('posts', { tags: 'only', reviewer: 2, _status: 'published' })
          return (await read(lontar, 1))['updatedAt']
        })

        project.configure(many)
        await project.apply()
        expect(warn.mock.calls.flat().join('\n')).toContain('the first entry in relationTo')
        expect(await project.create()).toEqual([])

        await project.use(async (lontar) => {
          expect(await read(lontar, 1)).toMatchObject({
            tags: ['it\'s "quoted" é'],
            rating: [4.5],
            level: [3],
            seo: { keywords: ['cms'] },
            owner: author(2),
            reviewer: author(1),
            links: [author(3), author(1), author(2)],
            updatedAt,
          })
          expect(await read(lontar, 2)).toMatchObject({
            tags: ['only'],
            label: ['plain'],
            rating: null,
            owner: null,
            links: [],
          })
          const pending = {
            tags: ['pending'],
            rating: [2],
            seo: { keywords: ['draft'] },
            owner: author(3),
            reviewer: author(1),
            links: [author(2), author(1)],
          }
          expect(await read(lontar, 1, { draft: true })).toMatchObject(pending)
          await lontar.publish('posts', 1)
          expect(await read(lontar, 1)).toMatchObject(pending)
          const created = await lontar.create('posts', { tags: ['new'], reviewer: author(1) })
          expect(created).toMatchObject({ tags: ['new'], label: ['listed'] })

          await lontar.update('posts', 1, {
            tags: ['first', 'second'],
            rating: [1.5, 9],
            level: [],
            seo: { keywords: ['a', 'b'] },
            owner: team(1),
            links: [team(1), author(2), author(1)],
            _status: 'published',
          })
          await lontar.update('posts', 1, {
            data: { tags: ['next', 'x'], owner: author(2), links: [author(3), team(3), author(1)] },
            draft: true,
          })
        })

        warn.mockClear()
        project.configure(single)
        await project.apply()
        const warnings = warn.mock.calls.flat().join('\n')
        expect(warnings).toContain('"posts.tags" into a single value')
        expect(warnings).toContain('Migration keeps only references to "authors" in "posts_links"')
        expect(await project.create()).toEqual([])

        await project.use(async (lontar) => {
          expect(await read(lontar, 1)).toMatchObject({
            tags: 'first',
            rating: 1.5,
            level: null,
            seo: { keywords: 'a' },
            owner: null,
            reviewer: 1,
            links: [2, 1],
          })
          const pending = { tags: 'next', rating: 1.5, owner: 2, reviewer: 1, links: [3, 1] }
          expect(await read(lontar, 1, { draft: true })).toMatchObject(pending)
          await lontar.publish('posts', 1)
          expect(await read(lontar, 1)).toMatchObject(pending)
          // New rows get the default of the current shape.
          const created = await lontar.create('posts', { tags: 'new', reviewer: 1 })
          expect(created).toMatchObject({ tags: 'new', label: 'plain' })
        })
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )

    it(
      'changes nothing when a required value would be missing, and works once the rows are fixed',
      async () => {
        const before = `
          title: f.text(),
          tags: f.text({ hasMany: true }),
          owner: f.relationship({ relationTo: ['authors', 'teams'], required: true }),`
        const after = `
          title: f.text(),
          tags: f.text({ required: true }),
          owner: f.relationship({ relationTo: 'authors', required: true }),`

        vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.spyOn(console, 'log').mockImplementation(() => {})
        const project = await createProject(dialect)
        project.configure(before)
        await project.apply()
        await project.use(async (lontar) => {
          await seedTargets(lontar)
          await lontar.create('posts', { tags: ['a', 'b'], owner: author(2), _status: 'published' })
          await lontar.create('posts', { tags: ['c'], owner: team(1), _status: 'published' })
          await lontar.create('posts', { tags: [], owner: author(1), _status: 'published' })
        })

        project.configure(after)
        expect(await project.create()).toHaveLength(1)
        await expect(project.migrate()).rejects.toThrow()

        project.configure(before)
        await project.use(async (lontar) => {
          expect(await read(lontar, 1)).toMatchObject({ tags: ['a', 'b'], owner: author(2) })
          expect(await read(lontar, 2)).toMatchObject({ tags: ['c'], owner: team(1) })
          await lontar.update('posts', 2, { owner: author(3), _status: 'published' })
        })
        project.configure(after)
        await expect(project.migrate()).rejects.toThrow()

        project.configure(before)
        await project.use((lontar) =>
          lontar.update('posts', 3, { tags: ['fixed'], _status: 'published' }),
        )
        project.configure(after)
        await project.migrate()
        await project.use(async (lontar) => {
          expect(await read(lontar, 1)).toMatchObject({ tags: 'a', owner: 2 })
          expect(await read(lontar, 2)).toMatchObject({ tags: 'c', owner: 3 })
          expect(await read(lontar, 3)).toMatchObject({ tags: 'fixed', owner: 1 })
        })
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )

    it(
      'converts drafts to the new value type and keeps JSON that is not a list',
      async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const project = await createProject(dialect)
        project.configure(`
          title: f.text(),
          note: f.text(),
          label: f.number({ hasMany: true }),
          count: f.text({ hasMany: true }),
          score: f.number({ hasMany: true }),
          rows: f.json(),
          meta: f.json(),`)
        await project.apply()
        const rows = [{ a: 1 }, { b: 2 }]
        const meta = { deep: { x: 'y' } }
        await project.use(async (lontar) => {
          const published = { note: '', label: [1.5, 2], count: ['12'], score: [2.5], rows, meta }
          await lontar.create('posts', { ...published, _status: 'published' })
          await lontar.update('posts', 1, {
            data: { label: [4.5], count: ['-7.25', '1'], score: [4.5], title: 'Pending' },
            draft: true,
          })
          await lontar.create('posts', { note: 'x', _status: 'published' })
          await lontar.update('posts', 2, { data: { count: ['many'] }, draft: true })
        })

        project.configure(`
          title: f.text(),
          note: f.text({ hasMany: true }),
          label: f.text(),
          count: f.number(),
          score: f.number({ integer: true }),
          rows: f.text(),
          meta: f.text(),`)
        await project.apply()
        await project.use(async (lontar) => {
          const live = await read(lontar, 1)
          expect(live).toMatchObject({ note: [], label: '1.5', count: 12, score: 3 })
          expect(JSON.parse(live['rows'] as string)).toEqual(rows)
          expect(JSON.parse(live['meta'] as string)).toEqual(meta)

          await lontar.publish('posts', 1)
          const doc = await read(lontar, 1)
          expect(doc).toMatchObject({ title: 'Pending', note: [], label: '4.5', count: -7.25 })
          expect(doc['score']).toBe(5)
          expect(JSON.parse(doc['rows'] as string)).toEqual(rows)
          expect(JSON.parse(doc['meta'] as string)).toEqual(meta)
          expect(await read(lontar, 2, { draft: true })).toMatchObject({ note: ['x'], count: null })
        })
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )

    it(
      'converts every locale of localized fields',
      async () => {
        const single = `
          title: f.text(),
          tags: f.text({ localized: true }),
          seo: f.group({ localized: true, fields: { keywords: f.text() } }),
          owner: f.relationship({ relationTo: 'authors', localized: true }),
          links: f.relationship({ relationTo: 'authors', hasMany: true, localized: true }),`
        const many = `
          title: f.text(),
          tags: f.text({ hasMany: true, localized: true }),
          seo: f.group({ localized: true, fields: { keywords: f.text({ hasMany: true }) } }),
          owner: f.relationship({ relationTo: ['authors', 'teams'], localized: true }),
          links: f.relationship({
            relationTo: ['authors', 'teams'], hasMany: true, localized: true,
          }),`

        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const project = await createProject(dialect, { localized: true })
        project.configure(single)
        await project.apply()
        await project.use(async (lontar) => {
          await seedTargets(lontar)
          await lontar.create('posts', {
            data: {
              tags: 'hi',
              seo: { keywords: 'k' },
              owner: 1,
              links: [2, 1],
              _status: 'published',
            },
            locale: 'en',
          })
          await lontar.update('posts', 1, {
            data: {
              tags: 'halo',
              seo: { keywords: 'kunci' },
              owner: 2,
              links: [3],
              _status: 'published',
            },
            locale: 'id',
          })
          await lontar.update('posts', 1, {
            data: { tags: 'draf', seo: { keywords: 'baru' }, owner: 3, links: [1, 3] },
            locale: 'id',
            draft: true,
          })
        })

        project.configure(many)
        await project.apply()
        const en = { tags: ['hi'], owner: author(1), links: [author(2), author(1)] }
        await project.use(async (lontar) => {
          expect(await read(lontar, 1, { locale: 'en' })).toMatchObject({
            ...en,
            seo: { keywords: ['k'] },
          })
          expect(await read(lontar, 1, { locale: 'id' })).toMatchObject({
            tags: ['halo'],
            seo: { keywords: ['kunci'] },
            owner: author(2),
            links: [author(3)],
          })
          expect(await read(lontar, 1, { locale: 'en', draft: true })).toMatchObject(en)
          expect(await read(lontar, 1, { locale: 'id', draft: true })).toMatchObject({
            tags: ['draf'],
            seo: { keywords: ['baru'] },
            owner: author(3),
            links: [author(1), author(3)],
          })
        })

        project.configure(single)
        await project.apply()
        await project.use(async (lontar) => {
          expect(await read(lontar, 1, { locale: 'id' })).toMatchObject({
            tags: 'halo',
            seo: { keywords: 'kunci' },
            owner: 2,
            links: [3],
          })
          expect(await read(lontar, 1, { locale: 'id', draft: true })).toMatchObject({
            tags: 'draf',
            seo: { keywords: 'baru' },
            owner: 3,
            links: [1, 3],
          })
        })
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )

    it(
      'keeps content when localized changes on fields inside layouts, points and polymorphic relationships',
      async () => {
        const fields = (localized: boolean) => `
          layout: f.tabs({ tabs: [{ label: 'Main', fields: {
            line: f.row({ fields: { title: f.text({ localized: ${localized} }) } }),
            location: f.point({ localized: ${localized} }),
            owner: f.relationship({ relationTo: ['authors', 'teams'], localized: ${localized} }),
          } }] }),`
        const content = { title: 'Hello', location: [106.8, -6.2], owner: team(2) }

        const project = await createProject(dialect, { localized: true })
        project.configure(fields(false))
        await project.apply()
        await project.use(async (lontar) => {
          await seedTargets(lontar)
          await lontar.create('posts', { ...content, _status: 'published' })
        })

        project.configure(fields(true))
        await project.apply()
        await project.use(async (lontar) => {
          expect(await read(lontar, 1, { locale: 'en' })).toMatchObject(content)
        })

        project.configure(fields(false))
        await project.apply()
        await project.use(async (lontar) => {
          expect(await read(lontar, 1)).toMatchObject(content)
        })
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )

    it(
      'refuses to change localized and the shape of a field at once, and leaves the snapshot alone',
      async () => {
        const project = await createProject(dialect, { localized: true })
        project.configure(`
          tags: f.text(),
          owner: f.relationship({ relationTo: 'authors' }),
          links: f.relationship({ relationTo: 'authors', hasMany: true }),`)
        await project.create()
        const before = project.snapshotFile()

        const changes = [
          `tags: f.text({ hasMany: true, localized: true }),
           owner: f.relationship({ relationTo: 'authors' }),
           links: f.relationship({ relationTo: 'authors', hasMany: true }),`,
          `tags: f.text(),
           owner: f.relationship({ relationTo: ['authors', 'teams'], localized: true }),
           links: f.relationship({ relationTo: 'authors', hasMany: true }),`,
          `tags: f.text(),
           owner: f.relationship({ relationTo: 'authors' }),
           links: f.relationship({ relationTo: ['authors', 'teams'], hasMany: true, localized: true }),`,
        ]
        for (const change of changes) {
          project.configure(change)
          await expect(project.create()).rejects.toThrow('changes both "localized" and')
        }
        expect(project.snapshotFile()).toBe(before)
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )

    it(
      'adds the new field types and ignores layout changes',
      async () => {
        const project = await createProject(dialect)
        project.configure('title: f.text(),')
        await project.apply()

        const added = `
          embed: f.json(),
          snippet: f.code({ language: 'html' }),
          look: f.radio({ options: ['wide', 'narrow'] }),
          location: f.point(),
          tags: f.text({ hasMany: true }),
          owner: f.relationship({ relationTo: ['authors', 'teams'] }),
          links: f.relationship({ relationTo: ['authors', 'teams'], hasMany: true }),`
        project.configure(`title: f.text(), ${added}`)
        await project.apply()

        const content = {
          title: 'Hello',
          embed: { a: [1] },
          snippet: '<b>',
          look: 'wide',
          location: [1.5, 2.5],
          tags: ['a', 'b'],
          owner: team(1),
          links: [team(2), author(1)],
        }
        await project.use(async (lontar) => {
          await seedTargets(lontar)
          await lontar.create('posts', { ...content, _status: 'published' })
          expect(await read(lontar, 1)).toMatchObject(content)
        })

        project.configure(`layout: f.tabs({ tabs: [
          { label: 'Main', fields: { line: f.row({ fields: { title: f.text() } }) } },
          { label: 'More', fields: { more: f.collapsible({ label: 'More', fields: { ${added} } }) } },
        ] }),`)
        expect(await project.create()).toEqual([])
        project.configure(`${added} title: f.text(),`)
        expect(await project.create()).toEqual([])
      },
      MIGRATION_TEST_TIMEOUT_MS,
    )
  })
}
