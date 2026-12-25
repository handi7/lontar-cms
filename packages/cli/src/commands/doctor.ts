import { styleText } from 'node:util'
import type { Config } from '@lontar/core'
import { loadConfig } from '../config'
import {
  errorMessage,
  ok,
  problem,
  redact,
  skipped,
  type CheckResult,
  type CheckStatus,
} from '../doctor/check'
import { checkEnvironment, checkNode, checkPackages } from '../doctor/environment'
import { checkDatabase, checkSchema, checkTypes } from '../doctor/project'
import { closeDb } from '../utils/db'
import { resolveMigrationsDir } from '../utils/migrations-dir'

export interface DoctorOptions {
  cwd?: string
  envFile?: string
  migrationsDir?: string
  /** Path of the generated types file. Default: `lontar-types.ts`. */
  types?: string
}

export interface DoctorReport {
  results: CheckResult[]
  problems: number
  warnings: number
  /** The database did not answer, so its connection may still be open. */
  timedOut: boolean
}

interface ConfigIssueLike {
  issues?: unknown
}

async function checkConfig(
  cwd: string,
  envFile?: string,
): Promise<{ result: CheckResult; config?: Config }> {
  try {
    const config = await loadConfig(cwd, { envFile })
    const collections = config.collections.length
    const globals = config.globals?.length ?? 0
    const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
    const summary = `${count(collections, 'collection')}, ${count(globals, 'global')}`
    return { result: ok(`Config is valid (${summary})`), config }
  } catch (error) {
    // The config loads its own copy of @lontar/core, so `instanceof LontarConfigError` fails.
    const issues = (error as ConfigIssueLike | null)?.issues
    const details = Array.isArray(issues) ? issues.map(String) : [errorMessage(error)]
    return { result: problem('Config is not valid', { details }) }
  }
}

const NEEDS_CONFIG = ['Environment', 'Database', 'Migrations', 'Generated types']

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const cwd = options.cwd ?? process.cwd()
  const results = [checkNode(cwd), checkPackages(cwd)]
  const { result, config } = await checkConfig(cwd, options.envFile)
  results.push(result)

  let timedOut = false
  if (config) {
    const migrationsDir = resolveMigrationsDir(cwd, config.db, options.migrationsDir)
    results.push(...checkEnvironment(config.secret))
    const database = await checkDatabase(config, migrationsDir)
    timedOut = database.timedOut
    results.push(...database.results)
    results.push(checkSchema(cwd, config, migrationsDir))
    results.push(checkTypes(cwd, config, options.types))
    if (!timedOut) await closeDb(config.db)
  } else {
    results.push(...NEEDS_CONFIG.map((name) => skipped(`${name}: needs a valid config`)))
  }

  const secrets = [config?.secret, process.env.LONTAR_SECRET]
  const count = (status: CheckStatus) => results.filter((item) => item.status === status).length
  return {
    results: results.map((item) => ({
      ...item,
      message: redact(item.message, secrets),
      details: item.details?.map((line) => redact(line, secrets)),
    })),
    problems: count('problem'),
    warnings: count('warning'),
    timedOut,
  }
}

const SYMBOLS: Record<CheckStatus, { symbol: string; color: 'green' | 'yellow' | 'red' | 'gray' }> =
  {
    ok: { symbol: '✓', color: 'green' },
    warning: { symbol: '!', color: 'yellow' },
    problem: { symbol: '✗', color: 'red' },
    skipped: { symbol: '-', color: 'gray' },
  }

function summarize({ problems, warnings }: DoctorReport): string {
  if (problems === 0 && warnings === 0) return 'No problems found'
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
  return [problems && count(problems, 'problem'), warnings && count(warnings, 'warning')]
    .filter(Boolean)
    .join(', ')
}

export function formatReport(report: DoctorReport): string {
  const lines = report.results.flatMap(({ status, message, details = [], fix }) => {
    const { symbol, color } = SYMBOLS[status]
    const suffix = status === 'skipped' ? ' (skipped)' : ''
    return [
      `${styleText(color, symbol)} ${message}${suffix}`,
      ...details.map((line) => `    ${line.replaceAll('\n', '\n    ')}`),
      ...(fix ? [`    ${fix}`] : []),
    ]
  })
  return [...lines, '', summarize(report)].join('\n')
}

/** Checks the project and prints what to fix. Changes nothing. */
export async function doctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const report = await runDoctor(options)
  console.log(formatReport(report))
  return report
}
