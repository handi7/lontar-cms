import { describe, expect, it } from 'vitest'
import { fields as f } from '../../fields'
import { parseFormDataFields } from './collection-upload'

describe('parseFormDataFields', () => {
  it('reads objects and lists from JSON', () => {
    const fields = {
      tags: f.text({ hasMany: true }),
      scores: f.number({ hasMany: true }),
      place: f.point(),
      extra: f.json(),
      seo: f.group({ fields: { title: f.text() } }),
      links: f.array({ fields: { url: f.text() } }),
      body: f.blocks({ blocks: [{ slug: 'quote', fields: { text: f.text() } }] }),
    }
    const values = {
      tags: ['a', 'b'],
      scores: [1, 2],
      place: [106.8, -6.2],
      extra: { any: [true] },
      seo: { title: 'x' },
      links: [{ url: '/a' }],
      body: [{ blockType: 'quote', text: 'x' }],
    }
    const form = Object.fromEntries(
      Object.entries(values).map(([name, value]) => [name, JSON.stringify(value)]),
    )
    expect(parseFormDataFields(form, fields)).toEqual(values)
  })

  it('keeps text as it is, also when it looks like JSON', () => {
    const fields = { alt: f.text(), year: f.number(), shown: f.checkbox(), extra: f.json() }
    expect(
      parseFormDataFields({ alt: '[1]', year: '2026', shown: 'true', extra: 'plain' }, fields),
    ).toEqual({ alt: '[1]', year: 2026, shown: true, extra: 'plain' })
  })
})
