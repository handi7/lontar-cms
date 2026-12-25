import fs from 'node:fs'
import path from 'node:path'
import type { Config } from '@lontar/core'
import { hasSchemaChanges } from '../utils/drizzle-kit'
import { generateTypes } from '../typegen/generator'
import { errorMessage, ok, problem, skipped, warning, type CheckResult } from './check'

const DATABASE_LABELS: Record<string, string> = { mysql: 'MySQL', postgres: 'PostgreSQL' }
export const DATABASE_TIMEOUT_MS = 10_000

export class TimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`no answer in ${ms / 1000} seconds`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

interface DriverError {
  code?: string
  address?: string
  hostname?: string
  port?: number
  cause?: unknown
  errors?: unknown[]
}

/**
 * The host and error code of a failed connection. Never the message of the driver: it can
 * contain the user name, and Drizzle puts the whole query in it.
 */
function describeConnectionError(error: unknown): string {
  if (error instanceof TimeoutError) return error.message
  let current = error as DriverError | undefined
  for (let depth = 0; current && depth < 5; depth++) {
    if (current.code) {
      const host = current.address ?? current.hostname
      const port = current.port === undefined ? '' : `:${current.port}`
      return host ? `${current.code}, ${host}${port}` : current.code
    }
    current = (current.cause ?? current.errors?.[0]) as DriverError | undefined
  }
  return 'unknown error'
}

function pendingResult(pending: readonly string[]): CheckResult {
  if (pending.length === 0) return ok('Every migration has been run')
  const count = pending.length === 1 ? '1 migration has' : `${pending.length} migrations have`
  return problem(`${count} not been run`, { details: pending, fix: 'Run `lontar migrate`' })
}

/** Connects to the database, and compares its migrations with the ones in the project. */
export async function checkDatabase(
  config: Config,
  migrationsDir: string,
  timeoutMs = DATABASE_TIMEOUT_MS,
): Promise<{ results: CheckResult[]; timedOut: boolean }> {
  const label = DATABASE_LABELS[config.db.name] ?? config.db.name
  if (!config.db.pendingMigrations) {
    const message = `Database and migrations: the ${label} adapter does not support this check`
    return { results: [skipped(message)], timedOut: false }
  }

  const hasMigrations = fs.existsSync(path.join(migrationsDir, 'meta', '_journal.json'))
  try {
    const pending = await withTimeout(config.db.pendingMigrations({ migrationsDir }), timeoutMs)
    const migrations = hasMigrations
      ? pendingResult(pending)
      : warning('There are no migrations yet', 'Run `lontar migrate:create`')
    return { results: [ok(`Connected to ${label}`), migrations], timedOut: false }
  } catch (error) {
    return {
      results: [
        problem(`Cannot connect to ${label} (${describeConnectionError(error)})`, {
          fix: 'Check that the database is running and that its URL is right',
        }),
        skipped('Migrations that have not been run: needs the database'),
      ],
      timedOut: error instanceof TimeoutError,
    }
  }
}

/** Asks Drizzle Kit for a migration in a temporary folder, and reports whether there is one. */
export function checkSchema(cwd: string, config: Config, migrationsDir: string): CheckResult {
  if (!fs.existsSync(path.join(migrationsDir, 'meta', '_journal.json'))) {
    return skipped('Config changes without a migration: there are no migrations yet')
  }

  // Inside the project, because the schema file imports drizzle-orm from its node_modules.
  const lontarDir = path.join(cwd, '.lontar')
  const hadLontarDir = fs.existsSync(lontarDir)
  fs.mkdirSync(lontarDir, { recursive: true })
  const tempDir = fs.mkdtempSync(path.join(lontarDir, 'doctor-'))
  try {
    const outDir = path.join(tempDir, 'migrations')
    fs.cpSync(migrationsDir, outDir, { recursive: true })
    if (!hasSchemaChanges({ cwd, config, schemaDir: tempDir, outDir })) {
      return ok('The config matches the migrations')
    }
    return problem('The config has changes without a migration', {
      fix: 'Run `lontar migrate:create`',
    })
  } catch (error) {
    return problem('Cannot compare the config with the migrations', {
      details: [errorMessage(error)],
    })
  } finally {
    fs.rmSync(hadLontarDir ? tempDir : lontarDir, { recursive: true, force: true })
  }
}

/** Ignores what a formatter changes, so a types file formatted by the project still matches. */
function withoutFormatting(source: string): string {
  return source.replace(/[\s;,'"|()]+/g, '')
}

export function checkTypes(
  cwd: string,
  config: Config,
  typesPath = 'lontar-types.ts',
): CheckResult {
  const file = path.resolve(cwd, typesPath)
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : undefined
  // Generated with `--client`, which leaves this part out.
  const client = current !== undefined && !current.includes('declare module')
  const flags = [
    ...(client ? ['--client'] : []),
    ...(typesPath === 'lontar-types.ts' ? [] : [`--output ${typesPath}`]),
  ]
  const command = `\`${['lontar generate:types', ...flags].join(' ')}\``
  if (current === undefined) return warning(`There is no ${typesPath}`, `Run ${command}`)
  if (withoutFormatting(current) === withoutFormatting(generateTypes(config, { client }))) {
    return ok(`${typesPath} is up to date`)
  }
  return problem(`${typesPath} is out of date`, { fix: `Run ${command}` })
}
