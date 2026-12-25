import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collection,
  fields as f,
  global,
  type DatabaseAdapter,
  type DocumentData,
  type GlobalConfig,
} from '@lontar/core'
import {
  isMySqlAvailable,
  mysqlAdapter,
  setupTestDatabase as setupMySqlTestDb,
} from '@lontar/db-mysql'
import {
  isPostgresAvailable,
  postgresAdapter,
  setupTestDatabase as setupPostgresTestDb,
} from '@lontar/db-postgres'
import { migrate } from './commands/migrate'
import { migrateCreate } from './commands/migrate-create'

// Before #542 the schema had no junction tables for globals, which is also what a schema without
// the field looks like. The first stage stands in for a project that upgrades.
const STAGES = {
  before: { links: '', localization: '' },
  after: {
    links: "links: f.relationship({ relationTo: 'posts', hasMany: true }),",
    localization: '',
  },
  localized: {
    links: "links: f.relationship({ relationTo: 'posts', hasMany: true, localized: true }),",
    localization: "localization: { locales: ['en', 'id'], defaultLocale: 'en' },",
  },
}

const DATABASES = [
  {
    name: 'MySQL',
    pkg: 'mysql',
    isAvailable: await isMySqlAvailable(),
    setup: setupMySqlTestDb,
    connect: (url: string) => mysqlAdapter({ url }),
  },
  {
    name: 'PostgreSQL',
    pkg: 'postgres',
    isAvailable: await isPostgresAvailable(),
    setup: setupPostgresTestDb,
    connect: (url: string) => postgresAdapter({ url }),
  },
]

const posts = collection({ slug: 'posts', fields: { title: f.text() } })
const menu = (localized: boolean): GlobalConfig =>
  global({
    slug: 'site-menu',
    fields: {
      title: f.text(),
      links: f.relationship({ relationTo: 'posts', hasMany: true, localized }),
    },
  })

function writeConfig(cwd: string, pkg: string, url: string, stage: keyof typeof STAGES): void {
  const { links, localization } = STAGES[stage]
  fs.writeFileSync(
    path.join(cwd, 'lontar.config.ts'),
    `import { defineConfig, collection, global, fields as f } from '@lontar/core'
import { ${pkg}Adapter } from '@lontar/db-${pkg}'

export default defineConfig({
  secret: 'integration-test-secret',
  db: ${pkg}Adapter({ url: '${url}' }),
  ${localization}
  collections: [collection({ slug: 'posts', fields: { title: f.text() } })],
  globals: [global({ slug: 'site-menu', fields: { title: f.text(), ${links} } })],
})
`,
    'utf-8',
  )
}

function readMigrations(cwd: string): Map<string, string> {
  const dir = path.join(cwd, 'migrations')
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.sql'))
  return new Map(files.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf-8')]))
}

describe.each(DATABASES)('hasMany on globals: migrations ($name) (#542)', (database) => {
  if (!database.isAvailable && process.env.CI) {
    throw new Error(`${database.name} is not reachable in CI.`)
  }

  it.skipIf(!database.isAvailable)(
    'adds the junction table to an existing project and localizes it later',
    async () => {
      const cwd = fs.mkdtempSync(path.join(import.meta.dirname, '../.tmp-cli-test-global-many-'))
      const testDb = await database.setup()

      async function runStage(stage: keyof typeof STAGES): Promise<string> {
        const known = stage === 'before' ? new Map<string, string>() : readMigrations(cwd)
        writeConfig(cwd, database.pkg, testDb.url, stage)
        await migrateCreate({ cwd, name: stage })
        await migrate({ cwd })
        const added = [...readMigrations(cwd)].filter(([name]) => !known.has(name))
        expect(added).toHaveLength(1)
        return added[0]![1]
      }
      async function withAdapter<T>(run: (db: DatabaseAdapter) => Promise<T>): Promise<T> {
        const db = database.connect(testDb.url)
        try {
          return await run(db)
        } finally {
          await db.close()
        }
      }

      try {
        await runStage('before')
        await withAdapter(async (db) => {
          for (const title of ['One', 'Two'])
            await db.create({ collection: posts, data: { title } })
          const before = global({ slug: 'site-menu', fields: { title: f.text() } })
          await db.updateGlobal({ global: before, data: { title: 'Main' } })
        })

        const sql = await runStage('after')
        expect(sql).toMatch(/CREATE TABLE [`"]site-menu_links[`"]/)
        expect(sql).not.toMatch(/DROP|[`"]site-menu[`"]/)
        await withAdapter(async (db) => {
          expect(await db.findGlobal({ global: menu(false) })).toMatchObject({
            title: 'Main',
            links: [],
          })
          await db.updateGlobal({ global: menu(false), data: { links: [2, 1] } })
        })

        await runStage('localized')
        await withAdapter(async (db) => {
          ;(db as DatabaseAdapter & { localization?: unknown }).localization = {
            locales: ['en', 'id'],
            defaultLocale: 'en',
          }
          const doc = (await db.findGlobal({ global: menu(true), locale: 'all' })) as DocumentData
          expect(doc).toMatchObject({ title: 'Main', links: { en: [2, 1], id: [] } })
        })
      } finally {
        await testDb.teardown()
        fs.rmSync(cwd, { recursive: true, force: true })
      }
    },
    60_000,
  )
})
