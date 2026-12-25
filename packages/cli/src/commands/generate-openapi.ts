import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { toOpenApiDocument } from '@lontar/core'
import { loadConfig } from '../config'

const DEFAULT_OUTPUT = 'openapi.json'

export interface GenerateOpenApiOptions {
  cwd?: string
  /** Default: `openapi.json`. */
  output?: string
  /** Only compare the file with the config. */
  check?: boolean
  envFile?: string
}

/** Compares the content, so a file that the project's formatter changed still matches. */
function isUpToDate(file: string, document: unknown): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')), document)
  } catch {
    return false
  }
}

/** Writes the OpenAPI document. Returns false when `check` finds a missing or outdated file. */
export async function generateOpenApi(options: GenerateOpenApiOptions = {}): Promise<boolean> {
  const { cwd = process.cwd(), output = DEFAULT_OUTPUT, check = false, envFile } = options
  const file = path.resolve(cwd, output)
  const document = JSON.stringify(toOpenApiDocument(await loadConfig(cwd, { envFile })), null, 2)

  if (check) {
    if (isUpToDate(file, JSON.parse(document))) {
      console.log(`${output} is up to date`)
      return true
    }
    const command =
      output === DEFAULT_OUTPUT
        ? 'lontar generate:openapi'
        : `lontar generate:openapi --output ${output}`
    const problem = fs.existsSync(file) ? 'is out of date' : 'does not exist'
    console.error(`${output} ${problem}. Run \`${command}\`.`)
    return false
  }

  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${document}\n`, 'utf-8')
  console.log(`Wrote the OpenAPI document to ${output}`)
  return true
}
