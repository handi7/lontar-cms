import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { run } from '../cli'
import { generateOpenApi } from './generate-openapi'

const configWith = (field: string) => `
  export default {
    secret: 'test',
    db: { name: 'mysql' },
    collections: [{ slug: 'posts', fields: { ${field}: { type: 'text', required: true } } }],
  }
`

describe('lontar generate:openapi', () => {
  let cwd: string
  let error: MockInstance<typeof console.error>

  const read = (file: string) =>
    JSON.parse(fs.readFileSync(path.join(cwd, file), 'utf-8')) as Record<string, unknown>

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lontar-cli-openapi-'))
    fs.writeFileSync(path.join(cwd, 'lontar.config.js'), configWith('title'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = 0
    fs.rmSync(cwd, { recursive: true, force: true })
  })

  it('writes openapi.json, or the file given', async () => {
    expect(await generateOpenApi({ cwd })).toBe(true)
    expect(read('openapi.json')).toMatchObject({
      openapi: '3.1.0',
      components: { schemas: { Post: { properties: { title: { type: 'string' } } } } },
    })
    await generateOpenApi({ cwd, output: 'docs/api.json' })
    expect(read('docs/api.json')).toEqual(read('openapi.json'))
  })

  it('checks the file without writing it', async () => {
    expect(await generateOpenApi({ cwd, check: true })).toBe(false)
    expect(error).toHaveBeenLastCalledWith(
      'openapi.json does not exist. Run `lontar generate:openapi`.',
    )
    expect(fs.existsSync(path.join(cwd, 'openapi.json'))).toBe(false)

    await generateOpenApi({ cwd, output: 'api.json' })
    const formatted = JSON.stringify(read('api.json'))
    fs.writeFileSync(path.join(cwd, 'api.json'), formatted)
    expect(await generateOpenApi({ cwd, output: 'api.json', check: true })).toBe(true)

    const outdated = formatted.replace('Lontar API', 'Old API')
    fs.writeFileSync(path.join(cwd, 'api.json'), outdated)
    expect(await generateOpenApi({ cwd, output: 'api.json', check: true })).toBe(false)
    expect(error).toHaveBeenLastCalledWith(
      'api.json is out of date. Run `lontar generate:openapi --output api.json`.',
    )
    expect(fs.readFileSync(path.join(cwd, 'api.json'), 'utf-8')).toBe(outdated)
  })

  it('exits with 1 when the check fails', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    await run(['generate:openapi', '--check', '--output=api.json'])
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    await run(['generate:openapi', '-o', 'api.json'])
    await run(['generate:openapi', '--check', '--output', 'api.json'])
    expect(process.exitCode).toBe(0)
  })
})
