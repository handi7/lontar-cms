function toFormValue(value: unknown): string {
  if (value === null) return ''
  if (value instanceof Date) return value.toISOString()
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Encodes a document the way the upload route reads it: one part per field, objects as JSON. */
export function toUploadForm(data: object, file: Blob, filename?: string): FormData {
  const form = new FormData()
  for (const [name, value] of Object.entries(data)) {
    if (value !== undefined) form.set(name, toFormValue(value))
  }
  if (filename === undefined) form.set('file', file)
  else form.set('file', file, filename)
  return form
}
