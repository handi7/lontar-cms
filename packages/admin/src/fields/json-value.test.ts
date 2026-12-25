import { describe, expect, it } from 'vitest'
import { clientFieldsToZod, type ClientJsonField } from '@lontar/core/client'
import {
  formatJsonValue,
  getJsonTextError,
  InvalidJsonText,
  isSameJson,
  parseJsonText,
} from './json-value'

describe('json-value', () => {
  it.each([
    ['{"a": [1, null]}', { a: [1, null] }],
    ['"text"', 'text'],
    ['0', 0],
    ['  ', null],
  ])('parses %s', (text, value) => {
    expect(parseJsonText(text)).toEqual(value)
  })

  it.each([['text'], [{ a: 1 }], [''], [false]])('shows %j so that it parses back', (value) => {
    expect(parseJsonText(formatJsonValue(value))).toEqual(value === '' ? null : value)
  })

  it('keeps text that does not parse, in a value the schema rejects', () => {
    const invalid = parseJsonText('{not json')
    expect(invalid).toBeInstanceOf(InvalidJsonText)
    expect(formatJsonValue(invalid)).toBe('{not json')

    const field: ClientJsonField = { name: 'meta', label: 'Meta', type: 'json', required: false }
    const schema = clientFieldsToZod([field])
    expect(schema.safeParse({ meta: invalid }).success).toBe(false)
    expect(schema.safeParse({ meta: 'text' }).success).toBe(true)
  })

  it('reports a parse error and a value over the limit, ignoring whitespace', () => {
    expect(getJsonTextError('{not json', 100)).toBeTruthy()
    expect(getJsonTextError('', 1)).toBeNull()
    expect(getJsonTextError('[1,      2]', 5)).toBeNull()
    expect(getJsonTextError('[1, 2, 3]', 5)).toContain('exceeds maximum size of 5 bytes')
  })

  it('tells invalid text apart from other values', () => {
    expect(isSameJson(new InvalidJsonText('{'), undefined)).toBe(false)
    expect(isSameJson(new InvalidJsonText('{'), new InvalidJsonText('{'))).toBe(true)
    expect(isSameJson({ a: 1 }, { a: 1 })).toBe(true)
  })
})
