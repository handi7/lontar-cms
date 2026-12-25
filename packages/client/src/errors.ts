export interface LontarIssue {
  /** The field, such as `title` or `links.0.url`. Empty for the document as a whole. */
  path: string
  message: string
}

interface LontarApiErrorInit {
  status: number
  issues?: LontarIssue[]
  retryAfter?: number
  body?: unknown
}

/** The server answered, but not with a result. */
export class LontarApiError extends Error {
  override readonly name = 'LontarApiError'
  /** The HTTP status. */
  readonly status: number
  /** What is wrong with each field, when validation failed. */
  readonly issues: LontarIssue[]
  /** Seconds to wait before trying again, when the server says so. */
  readonly retryAfter?: number
  /** The response body: parsed JSON, or text. */
  readonly body: unknown

  constructor(message: string, { status, issues = [], retryAfter, body }: LontarApiErrorInit) {
    super(message)
    this.status = status
    this.issues = issues
    this.retryAfter = retryAfter
    this.body = body
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Field issues have a list as path, query issues a string. */
function toIssue(issue: unknown): LontarIssue {
  const { path, message } = isRecord(issue) ? issue : {}
  return {
    path: Array.isArray(path) ? path.join('.') : typeof path === 'string' ? path : '',
    message: typeof message === 'string' ? message : '',
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return seconds
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - Date.now()) / 1000))
}

export function toApiError(response: Response, body: unknown): LontarApiError {
  const { status } = response
  const details = isRecord(body) ? body : {}
  const message = [details.message, details.error].find((text) => text && typeof text === 'string')
  return new LontarApiError((message as string | undefined) ?? `Request failed with ${status}`, {
    status,
    issues: Array.isArray(details.issues) ? details.issues.map(toIssue) : [],
    retryAfter: parseRetryAfter(
      response.headers.get('Retry-After') ?? response.headers.get('X-Retry-After'),
    ),
    body,
  })
}
