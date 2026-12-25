import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '@lontar/core'
import { formatReport, runDoctor } from '../commands/doctor'
import { generateTypes } from '../typegen/generator'
import { redact } from './check'
import { checkEnvironment, checkNode, checkPackages } from './environment'
import { checkDatabase, checkTypes } from './project'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lontar-doctor-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function write(file: string, content: unknown): void {
  const target = path.join(dir, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content))
}

function install(versions: Record<string, string>): void {
  const names = Object.keys(versions)
  write('package.json', { dependencies: Object.fromEntries(names.map((name) => [name, '*'])) })
  for (const [name, version] of Object.entries(versions)) {
    write(`node_modules/${name}/package.json`, { version, engines: { node: '>=22.22.1' } })
  }
}

const config = (db: Record<string, unknown>) =>
  ({ secret: 'x'.repeat(32), db, collections: [] }) as unknown as Config

describe('checkNode', () => {
  it.each([
    ['22.22.0', 'problem'],
    ['22.22.1', 'ok'],
    ['22.9.0', 'problem'],
    ['24.0.0', 'ok'],
  ])('compares %s with what core needs', (version, status) => {
    install({ '@lontar/core': '1.0.0' })
    expect(checkNode(dir, version).status).toBe(status)
  })
})

describe('checkPackages', () => {
  it('accepts packages with one version', () => {
    install({ '@lontar/core': '1.0.0', '@lontar/admin': '1.0.0' })
    expect(checkPackages(dir)).toMatchObject({ status: 'ok' })
  })

  it('lists the versions when they differ', () => {
    install({ '@lontar/core': '1.1.0', '@lontar/admin': '1.0.0' })
    expect(checkPackages(dir)).toMatchObject({
      status: 'problem',
      details: ['@lontar/admin 1.0.0', '@lontar/core 1.1.0'],
    })
  })

  it('reports packages that are not installed', () => {
    write('package.json', { dependencies: { '@lontar/core': '1.0.0' } })
    expect(checkPackages(dir).message).toBe('Not installed: @lontar/core')
  })

  it('warns outside a project', () => {
    expect(checkPackages(dir).status).toBe('warning')
  })
})

describe('checkEnvironment', () => {
  it('warns about a short secret and a missing URL', () => {
    expect(checkEnvironment('short', {}).map((r) => r.status)).toEqual(['warning', 'warning'])
    expect(checkEnvironment('x'.repeat(32), { LONTAR_URL: 'https://a.test' })).toEqual([
      { status: 'ok', message: 'The secret and LONTAR_URL are set' },
    ])
  })
})

describe('checkDatabase', () => {
  it('names the host and code of a failed connection, and nothing else', async () => {
    const driver = Object.assign(new Error('Access denied for root:hunter2'), {
      code: 'ECONNREFUSED',
      address: '10.0.0.5',
      port: 3306,
    })
    const error = new Error('Failed query: select 1', { cause: driver })
    const db = { name: 'mysql', pendingMigrations: () => Promise.reject(error) }
    const { results } = await checkDatabase(config(db), dir)
    expect(results.map((r) => [r.status, r.message])).toEqual([
      ['problem', 'Cannot connect to MySQL (ECONNREFUSED, 10.0.0.5:3306)'],
      ['skipped', 'Migrations that have not been run: needs the database'],
    ])
  })

  it('stops waiting for a database that does not answer', async () => {
    const db = { name: 'postgres', pendingMigrations: () => new Promise(() => {}) }
    const { results, timedOut } = await checkDatabase(config(db), dir, 20)
    expect(timedOut).toBe(true)
    expect(results[0]?.message).toContain('no answer')
  })

  it('skips the check for an adapter that does not support it', async () => {
    const { results } = await checkDatabase(config({ name: 'custom' }), dir)
    expect(results.map((r) => r.status)).toEqual(['skipped'])
  })
})

describe('checkTypes', () => {
  const subject = config({ name: 'mysql' })

  it('compares the file, ignoring how it is formatted', () => {
    const types = generateTypes(subject)
    write('lontar-types.ts', types)
    expect(checkTypes(dir, subject).status).toBe('ok')
    write('lontar-types.ts', types.replaceAll("'", '"').replaceAll('\n', ';\n  '))
    expect(checkTypes(dir, subject).status).toBe('ok')
    write('lontar-types.ts', types.replace('collections', 'other'))
    expect(checkTypes(dir, subject).status).toBe('problem')
  })

  it('knows a file that was generated with --client', () => {
    const types = generateTypes(subject, { client: true })
    write('lontar-types.ts', types)
    expect(checkTypes(dir, subject).status).toBe('ok')
    write('lontar-types.ts', types.replace('collections', 'other'))
    expect(checkTypes(dir, subject)).toMatchObject({
      status: 'problem',
      fix: 'Run `lontar generate:types --client`',
    })
  })

  it('names the path in the command that fixes it', () => {
    expect(checkTypes(dir, subject, 'src/types.ts')).toMatchObject({
      status: 'warning',
      fix: 'Run `lontar generate:types --output src/types.ts`',
    })
  })
})

describe('redact', () => {
  it('hides credentials in URLs and the given secrets', () => {
    expect(redact('bad mysql://root:p%40ss@db.test/x and mysql://root@db.test')).toBe(
      'bad mysql://***@db.test/x and mysql://***@db.test',
    )
    expect(redact('secret is abcdef', ['abcdef', undefined, ''])).toBe('secret is ***')
    expect(redact('see https://example.com/a@b')).toBe('see https://example.com/a@b')
  })
})

describe('runDoctor', () => {
  it('lists every config error, and skips what needs the config', async () => {
    write(
      'lontar.config.ts',
      `throw Object.assign(new Error('Invalid'), { issues: ['a: one', 'b: mysql://u:p@h/x'] })`,
    )
    const report = await runDoctor({ cwd: dir })
    expect(report.results[2]).toMatchObject({
      status: 'problem',
      details: ['a: one', 'b: mysql://***@h/x'],
    })
    expect(report.results.slice(3).every((r) => r.status === 'skipped')).toBe(true)
    expect(report.problems).toBe(1)
  })
})

describe('formatReport', () => {
  it('prints a line per check, the fix below it, and a summary', () => {
    const text = formatReport({
      results: [
        { status: 'ok', message: 'Fine' },
        { status: 'problem', message: 'Broken', details: ['one'], fix: 'Fix it' },
        { status: 'skipped', message: 'Later' },
      ],
      problems: 1,
      warnings: 2,
      timedOut: false,
    })
    // eslint-disable-next-line no-control-regex -- strips the colors
    expect(text.replace(/\u001b\[\d+m/g, '')).toBe(
      '✓ Fine\n✗ Broken\n    one\n    Fix it\n- Later (skipped)\n\n1 problem, 2 warnings',
    )
  })
})
