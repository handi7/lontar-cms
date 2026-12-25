import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { isMySqlAvailable, setupTestDatabase as setupMySql } from '@lontar/db-mysql'
import { isPostgresAvailable, setupTestDatabase as setupPostgres } from '@lontar/db-postgres'
import { runDoctor, type DoctorReport } from '../commands/doctor'
import { generateTypesCommand } from '../commands/generate-types'
import { migrate } from '../commands/migrate'
import { migrateCreate } from '../commands/migrate-create'

const databases = [
  {
    name: 'mysql',
    label: 'MySQL',
    adapter: 'mysqlAdapter',
    available: await isMySqlAvailable(),
    setup: setupMySql,
  },
  {
    name: 'postgres',
    label: 'PostgreSQL',
    adapter: 'postgresAdapter',
    available: await isPostgresAvailable(),
    setup: setupPostgres,
  },
]

/** The checks after the config: database, migrations, schema and types. */
const outcome = (report: DoctorReport) =>
  report.results
    .filter((r) => !/Node|packages|Config is|secret|LONTAR_URL/.test(r.message))
    .map((r) => `${r.status}: ${r.message}`)

describe.each(databases)('lontar doctor on $label', (database) => {
  let cwd: string
  let testDb: { url: string; teardown: () => Promise<void> }

  function writeConfig(fields: string): void {
    fs.writeFileSync(
      path.join(cwd, 'lontar.config.ts'),
      `import { collection, defineConfig, fields as f } from '@lontar/core'
import { ${database.adapter} } from '@lontar/db-${database.name}'
export default defineConfig({
  secret: 'doctor-test-secret-at-least-32-characters',
  db: ${database.adapter}({ url: '${testDb.url}' }),
  collections: [collection({ slug: 'posts', fields: { ${fields} } })],
})
`,
    )
  }

  beforeAll(async () => {
    if (!database.available) return
    cwd = fs.mkdtempSync(path.join(import.meta.dirname, `../../.tmp-doctor-${database.name}-`))
    testDb = await database.setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(async () => {
    if (!database.available) return
    vi.restoreAllMocks()
    fs.rmSync(cwd, { recursive: true, force: true })
    await testDb.teardown()
  })

  it.skipIf(!database.available)(
    'follows a project from its first config to a schema change',
    async () => {
      const connected = `ok: Connected to ${database.label}`

      writeConfig('title: f.text()')
      expect(outcome(await runDoctor({ cwd }))).toEqual([
        connected,
        'warning: There are no migrations yet',
        'skipped: Config changes without a migration: there are no migrations yet',
        'warning: There is no lontar-types.ts',
      ])

      await migrateCreate({ cwd, name: 'initial' })
      await generateTypesCommand({ cwd })
      const pending = await runDoctor({ cwd })
      expect(outcome(pending)).toEqual([
        connected,
        'problem: 1 migration has not been run',
        'ok: The config matches the migrations',
        'ok: lontar-types.ts is up to date',
      ])
      expect(pending.results.find((r) => r.details)?.details).toEqual(['0000_initial'])

      await migrate({ cwd })
      const migrated = await runDoctor({ cwd })
      expect(migrated.problems).toBe(0)
      expect(outcome(migrated)[1]).toBe('ok: Every migration has been run')

      // A column that is replaced makes Drizzle Kit ask whether it was renamed.
      for (const fields of ['title: f.text(), summary: f.text()', 'headline: f.text()']) {
        writeConfig(fields)
        const before = fs.readdirSync(cwd, { recursive: true })
        expect(outcome(await runDoctor({ cwd }))).toEqual([
          connected,
          'ok: Every migration has been run',
          'problem: The config has changes without a migration',
          'problem: lontar-types.ts is out of date',
        ])
        expect(fs.readdirSync(cwd, { recursive: true })).toEqual(before)
      }
    },
    60_000,
  )
})
