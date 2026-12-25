/** One problem in a config: where it is, and what is wrong. */
export interface ConfigIssue {
  /** Config keys joined with dots, for example `collections.posts.fields.title`. */
  path: string
  message: string
}

const PLAIN_KEY = /^[A-Za-z0-9_-]+$/

/** Appends a key to a path. A key with spaces or dots, such as a tab label, goes in brackets. */
export function at(base: string, key: string | number): string {
  if (typeof key === 'number') return `${base}[${key}]`
  if (!PLAIN_KEY.test(key)) return `${base}[${JSON.stringify(key)}]`
  return base ? `${base}.${key}` : key
}

/** The path of a list item: by its slug, name or label when it has one, otherwise by its index. */
export function atItem(base: string, name: unknown, index: number): string {
  return at(base, typeof name === 'string' && name.trim() !== '' ? name : index)
}

/** Joins two paths. The base is empty for options at the root of the config. */
export function under(base: string, path: string): string {
  return base ? `${base}.${path}` : path
}

export function issue(path: string, message: string): ConfigIssue {
  return { path, message }
}

export function formatIssue({ path, message }: ConfigIssue): string {
  return path ? `${path}: ${message}` : message
}
