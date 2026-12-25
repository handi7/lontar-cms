import { atItem, issue, type ConfigIssue } from './issues'
import type { ActionConfig, ActionScope, ActionVariant, Endpoint } from './types'

const VALID_SCOPES = new Set<ActionScope>(['row', 'document', 'bulk'])
const VALID_VARIANTS = new Set<ActionVariant>([
  'default',
  'destructive',
  'secondary',
  'outline',
  'ghost',
  'link',
])
const ACTION_KEY_REGEX = /^[a-zA-Z0-9_-]+$/

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function validateKeyAndLabel(
  prefix: string,
  key: unknown,
  label: unknown,
  seenKeys: Set<string>,
  issues: ConfigIssue[],
): void {
  if (!isNonEmptyString(key) || !ACTION_KEY_REGEX.test(key)) {
    issues.push(
      issue(
        `${prefix}.key`,
        `key must be a non-empty string of letters, digits, hyphens or underscores.`,
      ),
    )
  } else if (seenKeys.has(key)) {
    issues.push(issue(`${prefix}.key`, `duplicate action key "${key}".`))
  } else {
    seenKeys.add(key)
  }

  if (!isNonEmptyString(label)) {
    issues.push(issue(`${prefix}.label`, `label must be a non-empty string.`))
  }
}

function validateGlobalScope(prefix: string, scope: unknown, issues: ConfigIssue[]): void {
  if (scope === undefined) return
  const scopes = Array.isArray(scope) ? scope : [scope]
  for (const s of scopes) {
    if (s !== 'document') {
      issues.push(issue(`${prefix}.scope`, `global actions only support "document" scope.`))
    }
  }
}

function validateCollectionScope(prefix: string, scope: unknown, issues: ConfigIssue[]): void {
  if (scope === undefined) {
    issues.push(issue(`${prefix}.scope`, `scope must be specified ("row", "document", or "bulk").`))
    return
  }
  const scopes = Array.isArray(scope) ? scope : [scope]
  if (scopes.length === 0) {
    issues.push(issue(`${prefix}.scope`, `scope must contain at least one valid scope.`))
    return
  }
  for (const s of scopes) {
    if (typeof s !== 'string' || !VALID_SCOPES.has(s as ActionScope)) {
      issues.push(
        issue(
          `${prefix}.scope`,
          `invalid scope "${String(s)}". Must be "row", "document", or "bulk".`,
        ),
      )
    }
  }
}

interface ValidateTargetParams {
  prefix: string
  key: unknown
  index: number
  endpoint: unknown
  component: unknown
  endpoints: readonly Endpoint[] | undefined
  scope: unknown
  issues: ConfigIssue[]
}

function resolveActionIdentifier(key: unknown, index: number): string {
  return typeof key === 'string' && key.trim() ? key : String(index)
}

function validateBulkEndpointPath(
  prefix: string,
  actionId: string,
  endpointName: string,
  endpointPath: string,
  scope: unknown,
  issues: ConfigIssue[],
): void {
  const scopes = Array.isArray(scope) ? scope : [scope]
  if (scopes.includes('bulk') && endpointPath.includes(':id')) {
    issues.push(
      issue(
        `${prefix}.endpoint`,
        `bulk action "${actionId}" refers to endpoint "${endpointName}" whose path contains ":id". Bulk endpoints must not take an ":id" parameter.`,
      ),
    )
  }
}

function validateEndpointTarget(params: ValidateTargetParams): void {
  const { prefix, key, index, endpoint, endpoints, scope, issues } = params
  if (!isNonEmptyString(endpoint)) {
    issues.push(issue(`${prefix}.endpoint`, `endpoint must be a non-empty string.`))
    return
  }
  const found = endpoints?.find((e) => e.name === endpoint)
  const actionId = resolveActionIdentifier(key, index)
  if (!found) {
    issues.push(
      issue(`${prefix}.endpoint`, `action "${actionId}" refers to unknown endpoint "${endpoint}".`),
    )
    return
  }
  validateBulkEndpointPath(prefix, actionId, endpoint, found.path, scope, issues)
}

function validateTarget(params: ValidateTargetParams): void {
  const { prefix, endpoint, component, issues } = params
  if (endpoint !== undefined && component !== undefined) {
    issues.push(issue(prefix, `specify either "endpoint" or "component", not both.`))
  } else if (endpoint === undefined && component === undefined) {
    issues.push(issue(prefix, `must specify either "endpoint" or "component".`))
  } else if (endpoint !== undefined) {
    validateEndpointTarget(params)
  } else if (component !== undefined && !isNonEmptyString(component)) {
    issues.push(issue(`${prefix}.component`, `component must be a non-empty string.`))
  }
}

function validateOptions(
  prefix: string,
  confirm: unknown,
  variant: unknown,
  issues: ConfigIssue[],
): void {
  if (confirm !== undefined && (typeof confirm !== 'string' || confirm.trim() === '')) {
    issues.push(issue(`${prefix}.confirm`, `confirm must be a non-empty string.`))
  }

  if (variant !== undefined) {
    const isString = typeof variant === 'string'
    if (!isString || !VALID_VARIANTS.has(variant as ActionVariant)) {
      const variantStr = isString ? variant : ''
      issues.push(issue(`${prefix}.variant`, `variant "${variantStr}" is invalid.`))
    }
  }
}

export function validateAction(
  action: unknown,
  index: number,
  where: string,
  endpoints: readonly Endpoint[] | undefined,
  isGlobal: boolean,
  seenKeys: Set<string>,
): ConfigIssue[] {
  const key = (action as { key?: unknown } | null | undefined)?.key
  const prefix = atItem(`${where}.admin.actions`, key, index)
  if (typeof action !== 'object' || action === null || Array.isArray(action)) {
    return [issue(prefix, `each action must be an object.`)]
  }

  const { label, scope, endpoint, component, confirm, variant } = action as Record<string, unknown>
  const issues: ConfigIssue[] = []

  validateKeyAndLabel(prefix, key, label, seenKeys, issues)

  if (isGlobal) {
    validateGlobalScope(prefix, scope, issues)
  } else {
    validateCollectionScope(prefix, scope, issues)
  }

  validateTarget({ prefix, key, index, endpoint, component, endpoints, scope, issues })
  validateOptions(prefix, confirm, variant, issues)

  return issues
}

export function validateActions(
  where: string,
  actions: readonly ActionConfig[] | undefined,
  endpoints: readonly Endpoint[] | undefined,
  isGlobal = false,
): ConfigIssue[] {
  if (actions === undefined) return []
  if (!Array.isArray(actions))
    return [issue(`${where}.admin.actions`, `admin.actions must be an array.`)]

  const seenKeys = new Set<string>()
  return actions.flatMap((action, index) =>
    validateAction(action, index, where, endpoints, isGlobal, seenKeys),
  )
}
