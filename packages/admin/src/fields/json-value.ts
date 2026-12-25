/**
 * Text in a JSON editor that does not parse. The form holds it instead of the text itself: a string
 * is a valid JSON value, so the raw text would pass validation and be saved as one. `toJSON` makes
 * it unserializable, which is what the field's schema rejects.
 */
export class InvalidJsonText {
  constructor(readonly text: string) {}

  toJSON(): undefined {
    return undefined
  }
}

/** The form value for what was typed. Empty text means no value. */
export function parseJsonText(text: string): unknown {
  if (text.trim() === '') return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return new InvalidJsonText(text)
  }
}

export function formatJsonValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  if (value instanceof InvalidJsonText) return value.text
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

/** Why the text cannot be saved, or null. The size is the serialized value's, as the schema counts it. */
export function getJsonTextError(text: string, maxBytes: number): string | null {
  if (text.trim() === '') return null
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(JSON.parse(text))).length
    return bytes > maxBytes
      ? `JSON exceeds maximum size of ${maxBytes} bytes (${bytes} bytes)`
      : null
  } catch (err) {
    return (err as Error).message || 'Invalid JSON'
  }
}

export function isSameJson(a: unknown, b: unknown): boolean {
  if (a instanceof InvalidJsonText || b instanceof InvalidJsonText) {
    return a instanceof InvalidJsonText && b instanceof InvalidJsonText && a.text === b.text
  }
  return JSON.stringify(a) === JSON.stringify(b)
}
