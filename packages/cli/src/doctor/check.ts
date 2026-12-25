export type CheckStatus = 'ok' | 'warning' | 'problem' | 'skipped'

export interface CheckResult {
  status: CheckStatus
  message: string
  /** More lines about the problem, such as each config error. */
  details?: readonly string[]
  /** What to do about it. */
  fix?: string
}

export const ok = (message: string): CheckResult => ({ status: 'ok', message })
export const skipped = (message: string): CheckResult => ({ status: 'skipped', message })
export const warning = (message: string, fix?: string): CheckResult => ({
  status: 'warning',
  message,
  fix,
})
export const problem = (
  message: string,
  extra: Pick<CheckResult, 'details' | 'fix'> = {},
): CheckResult => ({ status: 'problem', message, ...extra })

/** Hides the user and password of any URL in a text, and the given secrets. */
export function redact(text: string, secrets: readonly (string | undefined)[] = []): string {
  let result = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*(?::[^\s@]*)?@/gi, '$1***@')
  for (const secret of secrets) {
    if (secret && secret.length >= 4) result = result.replaceAll(secret, '***')
  }
  return result
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
