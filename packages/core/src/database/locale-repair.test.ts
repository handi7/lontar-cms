import { describe, expect, it } from 'vitest'
import { fields as f } from '../fields'
import type { Field } from '../fields/types'
import { repairLocaleValue, repairLocalizedDoc } from './locale-repair'

const locales = ['en', 'id', 'fr']
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'text', text }] })
const repair = (value: unknown, field: Field = f.text(), locale = 'id') =>
  repairLocaleValue(value, field, locale, { locales })

describe('repairLocaleValue (#541)', () => {
  it('takes the locale out of a dictionary stored as text, however often it was nested', () => {
    const once = JSON.stringify({ en: 'EN', id: 'ID', fr: null })
    const twice = JSON.stringify({ en: 'EN', id: once, fr: null })
    expect(repair(once)).toBe('ID')
    expect(repair(twice)).toBe('ID')
    expect(repair(once, f.text(), 'fr')).toBeNull()
    expect(repair('{"en":"EN","id":"ID"}')).toBe('ID')
  })

  it('accepts any key order and locales that left the config', () => {
    // jsonb sorts keys by length and then by name.
    expect(repair('{"en":"EN","fr":null,"id":"ID"}')).toBe('ID')
    expect(repair('{"id":"ID","en":"EN"}')).toBe('ID')
    expect(repair('{"de":null,"en":"EN","id":"ID","pt-BR":"PT"}')).toBe('ID')
    expect(repair({ de: 3, en: 1, id: 2 }, f.number())).toBe(2)
    expect(repair({ de: null, en: doc('EN'), id: doc('ID') }, f.richText())).toEqual(doc('ID'))
    expect(repair({ de: null, id: null, ...doc('ID') }, f.richText())).toEqual(doc('ID'))
  })

  it('empties [object Object] only where the database can have stored that', () => {
    const lost = '[object Object]'
    const context = { locales, lostText: lost }
    expect(repairLocaleValue(lost, f.text(), 'id', context)).toBeNull()
    expect(repairLocaleValue(lost, f.code(), 'id', context)).toBe(lost)
    expect(repair(lost)).toBe(lost)
  })

  it.each([
    ['plain text', 'Hello {"en":"EN","id":"ID"}'],
    ['spaced JSON', '{"en": "EN", "id": "ID"}'],
    ['one locale next to a key that looks like one', '{"id":"7","url":"/x"}'],
    ['keys that are not locales', '{"en":"EN","id":"ID","note":"x"}'],
    ['a dictionary without this locale', '{"en":"EN","fr":"FR"}'],
    ['a single key', '{"id":"ID"}'],
    ['values that are not text', '{"en":1,"id":2}'],
    ['broken JSON', '{"en":"EN","id":'],
  ])('leaves %s alone', (_name, value) => {
    expect(repair(value)).toBe(value)
  })

  it('leaves code and json content alone, where such JSON can be intended', () => {
    const code = '{"en":"EN","id":"ID"}'
    expect(repair(code, f.code())).toBe(code)
    const json = { en: 1, id: 2 }
    expect(repair(json, f.json())).toBe(json)
  })

  it('repairs values that are not text', () => {
    expect(repair({ en: ['a'], id: ['b'] }, f.text({ hasMany: true }))).toEqual(['b'])
    expect(repair({ en: 1, id: { en: 1, id: 2 } }, f.number())).toBe(2)
    const reference = { relationTo: 'posts', value: 1 }
    const owner = f.relationship({ relationTo: ['posts', 'pages'] })
    expect(repair({ en: null, id: reference }, owner)).toEqual(reference)
    expect(repair(reference, owner)).toBe(reference)
    expect(repair([1, 2], f.point())).toEqual([1, 2])
  })

  it('removes locale keys that were merged into a richText document', () => {
    const merged = { en: doc('EN'), id: null, ...doc('ID') }
    expect(repair(merged, f.richText())).toEqual(doc('ID'))
    expect(repair({ en: doc('EN'), id: merged }, f.richText())).toEqual(doc('ID'))
    expect(repair(doc('ID'), f.richText())).toEqual(doc('ID'))
  })
})

describe('repairLocalizedDoc (#541)', () => {
  it('repairs localized fields in layouts, groups, rows and blocks', () => {
    const title = f.text({ localized: true })
    const damaged = { en: 'EN', id: { en: 'EN', id: 'ID' } }
    const repaired = { en: 'EN', id: 'ID' }
    const fields = {
      line: f.row({ fields: { title } }),
      plain: f.text(),
      seo: f.group({ localized: true, fields: { heading: f.text() } }),
      meta: f.group({ fields: { title } }),
      rows: f.array({ fields: { title } }),
      body: f.blocks({ blocks: [{ slug: 'hero', fields: { title } }] }),
    }
    expect(
      repairLocalizedDoc(
        {
          title: damaged,
          plain: '{"en":"EN","id":"ID"}',
          seo: { heading: damaged },
          meta: { title: damaged },
          rows: [{ id: 'r1', title: damaged }],
          body: [
            { blockType: 'hero', title: damaged },
            { blockType: 'gone', title: damaged },
          ],
          removed: damaged,
        },
        fields,
        { locales },
      ),
    ).toEqual({
      title: repaired,
      plain: '{"en":"EN","id":"ID"}',
      seo: { heading: repaired },
      meta: { title: repaired },
      rows: [{ id: 'r1', title: repaired }],
      body: [
        { blockType: 'hero', title: repaired },
        { blockType: 'gone', title: damaged },
      ],
      removed: damaged,
    })
  })
})
