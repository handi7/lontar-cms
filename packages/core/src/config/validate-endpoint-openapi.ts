import type { z } from 'zod'
import { issue, type ConfigIssue } from './issues'
import type { Endpoint } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isZodSchema(value: unknown): value is z.core.$ZodType {
  return isRecord(value) && '_zod' in value
}

function validateSchema(where: string, key: string, schema: unknown): ConfigIssue[] {
  // Zod 3 schemas have `_def` but cannot be converted.
  if (!isRecord(schema) || (!isZodSchema(schema) && '_def' in schema)) {
    return [issue(`${where}.${key}`, `${key} must be a Zod 4 schema or a JSON Schema object.`)]
  }
  if (key !== 'query') return []
  const type = isZodSchema(schema) ? schema._zod.def.type : schema.type
  return type === 'object'
    ? []
    : [issue(`${where}.query`, 'query must describe an object, with a property per parameter.')]
}

/** Checks the `openapi` option of an endpoint, which only documents it (ADR 0034 §6). */
export function validateEndpointOpenApi(where: string, endpoint: Endpoint): ConfigIssue[] {
  const openapi: unknown = endpoint.openapi
  if (openapi === undefined || openapi === false) return []
  const at = `${where}.openapi`
  if (!isRecord(openapi)) return [issue(at, 'openapi must be an object or `false`.')]
  const issues = ['summary', 'description']
    .filter((key) => openapi[key] !== undefined && typeof openapi[key] !== 'string')
    .map((key) => issue(`${at}.${key}`, `${key} must be a string.`))
  for (const key of ['query', 'body', 'response']) {
    if (openapi[key] !== undefined) issues.push(...validateSchema(at, key, openapi[key]))
  }
  if (openapi.body !== undefined && endpoint.method === 'get') {
    issues.push(issue(`${at}.body`, 'a "get" endpoint has no body. Use query instead.'))
  }
  return issues
}
