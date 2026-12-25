import fs from 'node:fs'
import path from 'node:path'
import { ok, problem, warning, type CheckResult } from './check'

interface PackageJson {
  version?: string
  engines?: { node?: string }
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

const MIN_SECRET_LENGTH = 32

function readPackageJson(file: string): PackageJson | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as PackageJson
  } catch {
    return null
  }
}

/** Finds an installed package the way Node does, without going through its `exports`. */
function findInstalled(cwd: string, name: string): PackageJson | null {
  let dir = path.resolve(cwd)
  for (;;) {
    const found = readPackageJson(path.join(dir, 'node_modules', name, 'package.json'))
    if (found) return found
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function isOlder(version: string, minimum: string): boolean {
  const a = version.split('.').map(Number)
  const b = minimum.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0)
    if (difference !== 0) return difference < 0
  }
  return false
}

export function checkNode(cwd: string, version = process.versions.node): CheckResult {
  const range = findInstalled(cwd, '@lontar/core')?.engines?.node
  const minimum = range?.match(/^>=\s*(\d+(?:\.\d+){0,2})$/)?.[1]
  if (minimum && isOlder(version, minimum)) {
    return problem(`Node.js ${version} is older than ${minimum}`, {
      fix: `Install Node.js ${minimum} or newer`,
    })
  }
  return ok(`Node.js ${version}`)
}

export function checkPackages(cwd: string): CheckResult {
  const project = readPackageJson(path.join(cwd, 'package.json'))
  const names = Object.keys({ ...project?.dependencies, ...project?.devDependencies })
    .filter((name) => name.startsWith('@lontar/'))
    .sort()
  if (names.length === 0) {
    return warning('No @lontar/* packages in package.json', 'Run this in the root of your project')
  }

  const installed = names.map((name) => ({ name, version: findInstalled(cwd, name)?.version }))
  const missing = installed.filter((item) => !item.version).map((item) => item.name)
  if (missing.length > 0) {
    return problem(`Not installed: ${missing.join(', ')}`, { fix: 'Install the dependencies' })
  }

  const versions = new Set(installed.map((item) => item.version))
  if (versions.size > 1) {
    return problem('The @lontar/* packages have different versions', {
      details: installed.map((item) => `${item.name} ${item.version}`),
      fix: 'Update all of them to the same version',
    })
  }
  return ok(`@lontar/* packages are all ${[...versions].join()}`)
}

export function checkEnvironment(
  secret: string,
  env: Record<string, string | undefined> = process.env,
): CheckResult[] {
  const results: CheckResult[] = []
  if (secret.length < MIN_SECRET_LENGTH) {
    results.push(
      warning(
        `\`secret\` is shorter than ${MIN_SECRET_LENGTH} characters`,
        'Generate one with `openssl rand -base64 32`',
      ),
    )
  }
  if (!env.LONTAR_URL && !env.BETTER_AUTH_URL) {
    results.push(
      warning(
        'LONTAR_URL is not set',
        'Set it to the public URL of the app, and pass it as `baseURL` where you mount Lontar',
      ),
    )
  }
  return results.length > 0 ? results : [ok('The secret and LONTAR_URL are set')]
}
