import { issue, type ConfigIssue } from './issues'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateInfo(info: unknown): ConfigIssue[] {
  if (info === undefined) return []
  if (!isRecord(info)) return [issue('openapi.info', '`openapi.info` must be an object.')]
  return ['title', 'version', 'description']
    .filter((key) => info[key] !== undefined && typeof info[key] !== 'string')
    .map((key) => issue(`openapi.info.${key}`, `\`openapi.info.${key}\` must be a string.`))
}

export function validateOpenApi(openapi: unknown): ConfigIssue[] {
  if (openapi === undefined || openapi === false) return []
  if (!isRecord(openapi)) return [issue('openapi', '`openapi` must be an object or `false`.')]
  const issues = validateInfo(openapi.info)
  if (openapi.access !== undefined && typeof openapi.access !== 'function') {
    issues.push(issue('openapi.access', '`openapi.access` must be a function.'))
  }
  return issues
}
