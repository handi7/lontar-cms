import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Config } from '@lontar/core'

export function findDrizzleKitBin(cwd: string): string {
  try {
    const cwdReq = createRequire(path.join(cwd, 'noop.js'))
    const main = cwdReq.resolve('drizzle-kit')
    const bin = path.join(path.dirname(main), 'bin.cjs')
    if (fs.existsSync(bin)) return bin
  } catch {
    // ignore
  }

  try {
    const cliReq = createRequire(import.meta.url)
    const main = cliReq.resolve('drizzle-kit')
    const bin = path.join(path.dirname(main), 'bin.cjs')
    if (fs.existsSync(bin)) return bin
  } catch {
    // ignore
  }

  return 'drizzle-kit'
}

function toCommand(bin: string, args: string[]): [command: string, args: string[]] {
  return bin.endsWith('.cjs') || bin.endsWith('.js')
    ? [process.execPath, [bin, ...args]]
    : [bin, args]
}

export function getDialect(config: Config): string {
  return config.db.dialect ?? (config.db.name === 'postgres' ? 'postgresql' : config.db.name)
}

interface GenerateMigrationOptions {
  cwd: string
  config: Config
  /** Where to write the generated `schema.ts`. */
  schemaDir: string
  /** The migrations folder: Drizzle Kit compares with its snapshots and adds the migration. */
  outDir: string
}

function prepareGenerate({ cwd, config, schemaDir, outDir }: GenerateMigrationOptions): string[] {
  const schemaPath = path.join(schemaDir, 'schema.ts')
  fs.mkdirSync(schemaDir, { recursive: true })
  fs.writeFileSync(schemaPath, config.db.toSchemaFile(config), 'utf-8')
  const schema = path.relative(cwd, schemaPath)
  const out = path.relative(cwd, outDir) || 'migrations'
  return ['generate', '--dialect', getDialect(config), '--schema', schema, '--out', out]
}

/** Runs `drizzle-kit generate` in the terminal of the user, who may have to answer a question. */
export function runDrizzleGenerate(options: GenerateMigrationOptions, name?: string): void {
  const args = [...prepareGenerate(options), ...(name ? ['--name', name] : [])]
  const [command, commandArgs] = toCommand(findDrizzleKitBin(options.cwd), args)
  execFileSync(command, commandArgs, { cwd: options.cwd, stdio: 'inherit' })
}

/**
 * Whether the config needs a migration that `outDir` does not have. Adds that migration to
 * `outDir`, so pass a copy.
 */
export function hasSchemaChanges(options: GenerateMigrationOptions): boolean {
  const [command, args] = toCommand(findDrizzleKitBin(options.cwd), prepareGenerate(options))
  const result = spawnSync(command, args, { cwd: options.cwd, encoding: 'utf-8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (output.includes('No schema changes')) return false
  // Asking whether a column was renamed needs a terminal. It only asks when there are changes.
  if (result.status === 0 || output.includes('Interactive prompts require a TTY')) return true
  throw result.error ?? new Error(output.trim() || 'drizzle-kit failed')
}
