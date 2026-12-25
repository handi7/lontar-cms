import { at, atItem, issue, under, type ConfigIssue } from './issues'
import type { CollectionConfig, Config, Endpoint } from './types'
import { validateEndpointOpenApi } from './validate-endpoint-openapi'

/** First segments of root routes that built-in routes own (ADR 0029). */
export const RESERVED_ROOT_SEGMENTS: ReadonlySet<string> = new Set(['auth', 'globals', '_lontar'])
/** Static segment of a collection route (`/:collection/file/...`) that a custom path must not start with. */
export const RESERVED_COLLECTION_FIRST_SEGMENTS: ReadonlySet<string> = new Set(['file'])
/** Static segments after `/:id` that built-in collection routes own. */
export const RESERVED_DOCUMENT_SEGMENTS: ReadonlySet<string> = new Set([
  'versions',
  'publish',
  'unpublish',
])
/** Static segments after `/globals/:slug` that built-in global routes own. */
export const RESERVED_GLOBAL_SEGMENTS: ReadonlySet<string> = new Set([
  'versions',
  'publish',
  'unpublish',
])

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete'])
const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/
const STATIC_SEGMENT = /^[A-Za-z0-9_-]+$/
const PARAM_SEGMENT = /^:[A-Za-z_][A-Za-z0-9_]*$/

function isParam(segment: string): boolean {
  return PARAM_SEGMENT.test(segment)
}

function isNumeric(segment: string): boolean {
  return /^\d+$/.test(segment)
}

function validatePathShape(
  where: string,
  path: string,
): { issues: ConfigIssue[]; segments: string[] } {
  if (!path.startsWith('/') || path === '/' || path.endsWith('/')) {
    return {
      issues: [
        issue(
          `${where}.path`,
          `path "${path}" must start with "/", name at least one segment and not end with "/".`,
        ),
      ],
      segments: [],
    }
  }
  const segments = path.slice(1).split('/')
  const bad = segments.find((s) => !STATIC_SEGMENT.test(s) && !isParam(s))
  if (bad !== undefined) {
    return {
      issues: [
        issue(
          `${where}.path`,
          `path "${path}" has an invalid segment "${bad}". Use static segments or ":param" names; wildcards and regular expressions are not supported.`,
        ),
      ],
      segments: [],
    }
  }
  return { issues: [], segments }
}

function validateRootPath(
  where: string,
  path: string,
  segments: string[],
  collectionSlugs: ReadonlySet<string>,
): ConfigIssue[] {
  const first = segments[0] ?? ''
  if (isParam(first)) {
    return [
      issue(
        `${where}.path`,
        `path "${path}" starts with a parameter, which would match built-in routes.`,
      ),
    ]
  }
  if (RESERVED_ROOT_SEGMENTS.has(first)) {
    return [issue(`${where}.path`, `path "${path}" overlaps the built-in "/${first}" routes.`)]
  }
  if (collectionSlugs.has(first)) {
    return [issue(`${where}.path`, `path "${path}" overlaps the routes of collection "${first}".`)]
  }
  return []
}

function validateCollectionPath(where: string, path: string, segments: string[]): ConfigIssue[] {
  const first = segments[0] ?? ''
  if (first === ':id') {
    const second = segments[1]
    if (second === undefined || isParam(second)) {
      return [issue(`${where}.path`, `path "${path}" must follow "/:id" with a static segment.`)]
    }
    if (RESERVED_DOCUMENT_SEGMENTS.has(second)) {
      return [
        issue(`${where}.path`, `path "${path}" overlaps the built-in "/:id/${second}" route.`),
      ]
    }
    return []
  }
  if (isParam(first)) {
    return [issue(`${where}.path`, `path "${path}" may only start with the ":id" parameter.`)]
  }
  if (isNumeric(first)) {
    return [
      issue(
        `${where}.path`,
        `path "${path}" starts with a number, which would match a document id.`,
      ),
    ]
  }
  if (RESERVED_COLLECTION_FIRST_SEGMENTS.has(first)) {
    return [issue(`${where}.path`, `path "${path}" overlaps the built-in "/${first}" route.`)]
  }
  return []
}

function validateGlobalPath(where: string, path: string, segments: string[]): ConfigIssue[] {
  const first = segments[0] ?? ''
  if (RESERVED_GLOBAL_SEGMENTS.has(first)) {
    return [issue(`${where}.path`, `path "${path}" overlaps the built-in "/${first}" route.`)]
  }
  return []
}

function validateRateLimit(where: string, rateLimit: unknown): ConfigIssue[] {
  if (rateLimit === undefined) return []
  const invalid = issue(
    `${where}.rateLimit`,
    `rateLimit needs positive integer "window" (seconds) and "max".`,
  )
  if (typeof rateLimit !== 'object' || rateLimit === null) return [invalid]
  const { window, max } = rateLimit as { window?: unknown; max?: unknown }
  const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0
  return ok(window) && ok(max) ? [] : [invalid]
}

function validateEndpointFields(where: string, endpoint: Endpoint): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (typeof endpoint.name !== 'string' || !NAME.test(endpoint.name)) {
    issues.push(
      issue(`${where}.name`, `name must start with a letter and use letters, digits, "_" or "-".`),
    )
  }
  if (!METHODS.has(endpoint.method)) {
    issues.push(issue(`${where}.method`, `method must be one of get, post, put, patch, delete.`))
  }
  if (typeof endpoint.handler !== 'function')
    issues.push(issue(`${where}.handler`, `handler must be a function.`))
  if (endpoint.access !== undefined && typeof endpoint.access !== 'function') {
    issues.push(issue(`${where}.access`, `access must be a function.`))
  }
  if (endpoint.apiKey !== undefined && typeof endpoint.apiKey !== 'boolean') {
    issues.push(issue(`${where}.apiKey`, `apiKey must be a boolean.`))
  }
  issues.push(...validateRateLimit(where, endpoint.rateLimit))
  return issues
}

type Scope = 'root' | 'collection' | 'global'

function validateScopePath(
  scope: Scope,
  where: string,
  endpoint: Endpoint,
  collectionSlugs: ReadonlySet<string>,
): ConfigIssue[] {
  if (typeof endpoint.path !== 'string') return [issue(`${where}.path`, `path must be a string.`)]
  const { issues, segments } = validatePathShape(where, endpoint.path)
  if (issues.length > 0) return issues
  if (scope === 'root') return validateRootPath(where, endpoint.path, segments, collectionSlugs)
  if (scope === 'collection') return validateCollectionPath(where, endpoint.path, segments)
  return validateGlobalPath(where, endpoint.path, segments)
}

function validateEndpointList(
  scope: Scope,
  owner: string,
  endpoints: readonly Endpoint[] | undefined,
  collectionSlugs: ReadonlySet<string>,
): ConfigIssue[] {
  if (endpoints === undefined) return []
  const listPath = under(owner, 'endpoints')
  const list: unknown = endpoints
  if (!Array.isArray(list)) return [issue(listPath, 'endpoints must be an array.')]
  const issues: ConfigIssue[] = []
  const names = new Set<string>()
  const routes = new Set<string>()
  for (const [index, endpoint] of (list as readonly (Endpoint | null)[]).entries()) {
    const where = atItem(listPath, endpoint?.name, index)
    if (typeof endpoint !== 'object' || endpoint === null) {
      issues.push(issue(where, 'each endpoint must be an object.'))
      continue
    }
    issues.push(...validateEndpointFields(where, endpoint))
    issues.push(...validateEndpointOpenApi(where, endpoint))
    issues.push(...validateScopePath(scope, where, endpoint, collectionSlugs))
    if (names.has(endpoint.name))
      issues.push(issue(`${where}.name`, `endpoint name "${endpoint.name}" is used twice.`))
    names.add(endpoint.name)
    const route = `${endpoint.method} ${endpoint.path}`
    if (routes.has(route)) issues.push(issue(`${where}.path`, `"${route}" is declared twice.`))
    routes.add(route)
  }
  return issues
}

export function validateEndpoints(
  config: Pick<Config, 'endpoints' | 'collections' | 'globals'>,
): ConfigIssue[] {
  const slugs = new Set((config.collections ?? []).map((c: CollectionConfig) => c.slug))
  const issues = validateEndpointList('root', '', config.endpoints, slugs)
  for (const c of config.collections ?? []) {
    issues.push(
      ...validateEndpointList('collection', at('collections', c.slug), c.endpoints, slugs),
    )
  }
  for (const g of config.globals ?? []) {
    issues.push(...validateEndpointList('global', at('globals', g.slug), g.endpoints, slugs))
  }
  return issues
}
