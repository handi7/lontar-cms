import { describe, expect, it } from 'vitest'
import { fields as f } from '../fields'
import type { Config } from '../config/types'
import { mergeDraftLocaleData, projectCanonicalDoc, resolveOperationLocale } from './locale'

const fields = {
  title: f.text({ localized: true }),
  slug: f.text(),
  body: f.richText({ localized: true }),
  seo: f.group({ fields: { heading: f.text({ localized: true }), canonical: f.text() } }),
  items: f.array({ fields: { label: f.text({ localized: true }) } }),
}

describe('mergeDraftLocaleData with locale=all', () => {
  it('keeps locales that the body does not mention', () => {
    const merged = mergeDraftLocaleData(
      fields,
      { title: { en: 'News', id: 'Berita' }, slug: 'news' },
      { title: { id: 'Baru' } },
      'all',
      'en',
    )
    expect(merged.title).toEqual({ en: 'News', id: 'Baru' })
    expect(merged.slug).toBe('news')
  })

  it('merges localized subfields of groups and array rows per locale', () => {
    const merged = mergeDraftLocaleData(
      fields,
      {
        seo: { heading: { en: 'A', id: 'B' }, canonical: '/x' },
        items: [{ id: 'r1', label: { en: 'one', id: 'satu' } }],
      },
      {
        seo: { heading: { id: 'C' } },
        items: [{ id: 'r1', label: { id: 'dua' } }],
      },
      'all',
      'en',
    )
    expect(merged.seo).toEqual({ heading: { en: 'A', id: 'C' }, canonical: '/x' })
    expect(merged.items).toEqual([{ id: 'r1', label: { en: 'one', id: 'dua' } }])
  })

  it('replaces a legacy richText document instead of adding a locale key to it', () => {
    const legacy = { type: 'doc', content: [] }
    const merged = mergeDraftLocaleData(
      fields,
      { body: legacy },
      { body: { en: legacy } },
      'all',
      'en',
    )
    expect(merged.body).toEqual({ en: legacy })
  })
})

describe('mergeDraftLocaleData with a single locale', () => {
  it('moves a legacy richText document under the default locale', () => {
    const legacy = { type: 'doc', content: [] }
    const merged = mergeDraftLocaleData(
      fields,
      { body: legacy },
      { body: { type: 'doc' } },
      'id',
      'en',
    )
    expect(merged.body).toEqual({ en: legacy, id: { type: 'doc' } })
  })
})

describe('mergeDraftLocaleData with rows and cleared fields (#541)', () => {
  const rowFields = {
    kind: f.text(),
    url: f.text(),
    title: f.text({ localized: true }),
    cta: f.group({ localized: true, fields: { label: f.text() } }),
    links: f.array({ fields: { label: f.text({ localized: true }) } }),
  }
  const fields = {
    rows: f.array({ fields: rowFields }),
    body: f.blocks({ blocks: [{ slug: 'hero', fields: rowFields }] }),
    hero: f.group({ fields: { heading: f.text() } }),
    seo: f.group({ fields: { path: f.text(), title: f.text({ localized: true }) } }),
  }
  const stored = {
    id: 'r1',
    kind: 'link',
    url: '/old',
    title: { en: 'A', id: 'B' },
    cta: { label: { en: 'Go', id: 'Ayo' } },
    links: [{ id: 'l1', label: { en: 'one', id: 'satu' } }],
  }

  it('drops what a row leaves out and keeps the other locales of the rest', () => {
    const edit = { id: 'r1', kind: 'text', title: 'C', cta: { label: 'Mari' } }
    const expected = {
      id: 'r1',
      kind: 'text',
      title: { en: 'A', id: 'C' },
      cta: { label: { en: 'Go', id: 'Mari' } },
    }
    expect(mergeDraftLocaleData(fields, { rows: [stored] }, { rows: [edit] }, 'id', 'en')).toEqual({
      rows: [expected],
    })
    const block = { blockType: 'hero' }
    expect(
      mergeDraftLocaleData(
        fields,
        { body: [{ ...stored, ...block }] },
        { body: [{ ...edit, ...block }] },
        'id',
        'en',
      ),
    ).toEqual({ body: [{ ...expected, ...block }] })
  })

  it('restores a row without the fields it did not have', () => {
    const restored = { id: 'r1', kind: 'text', title: { en: 'A0' } }
    expect(
      mergeDraftLocaleData(fields, { rows: [stored] }, { rows: [restored] }, 'all', 'en'),
    ).toEqual({ rows: [{ id: 'r1', kind: 'text', title: { en: 'A0', id: 'B' } }] })
  })

  it('stores every localized field of a new row per locale', () => {
    const row = { title: 'C', cta: { label: 'Mari' }, links: [{ label: 'dua' }] }
    expect(mergeDraftLocaleData(fields, { rows: [stored] }, { rows: [row] }, 'id', 'en')).toEqual({
      rows: [
        {
          title: { id: 'C' },
          cta: { label: { id: 'Mari' } },
          links: [{ label: { id: 'dua' } }],
        },
      ],
    })
  })

  it('clears rows and groups that are set to null, but not the other locales of a group', () => {
    const original = {
      rows: [stored],
      body: [{ ...stored, blockType: 'hero' }],
      hero: { heading: 'H' },
      seo: { path: '/x', title: { en: 'A', id: 'B' } },
    }
    const cleared = { rows: null, body: null, hero: null, seo: null }
    expect(mergeDraftLocaleData(fields, original, cleared, 'id', 'en')).toEqual({
      rows: null,
      body: null,
      hero: null,
      seo: { path: null, title: { en: 'A', id: null } },
    })
  })
})

describe('resolveOperationLocale with localization.fallback', () => {
  const make = (fallback?: boolean) =>
    ({
      localization: { locales: ['en', 'id'], defaultLocale: 'en', fallback },
    }) as unknown as Config

  it('leaves fallback to the default locale when it is not disabled', () => {
    expect(resolveOperationLocale(make(), 'id')).toEqual({ locale: 'id', fallbackLocale: 'en' })
    expect(resolveOperationLocale(make(true), 'id', 'en').fallbackLocale).toBe('en')
  })

  it('turns fallback off for every read when fallback is false', () => {
    expect(resolveOperationLocale(make(false), 'id').fallbackLocale).toBe(false)
    expect(resolveOperationLocale(make(false), 'id', 'en').fallbackLocale).toBe(false)
  })
})

describe('projectCanonicalDoc is idempotent for localized richText', () => {
  const body = { type: 'doc', content: [{ type: 'paragraph' }] }
  const fields = { body: f.richText({ localized: true }), title: f.text({ localized: true }) }
  const ctx = { locale: 'id', defaultLocale: 'en' }

  it('keeps a richText document that is already projected', () => {
    const once = projectCanonicalDoc({ body: { id: body }, title: { id: 'Halo' } }, fields, ctx)
    expect(once.body).toEqual(body)
    expect(projectCanonicalDoc(once, fields, ctx)).toEqual(once)
  })
})

// Adapters store a localized group per field and locale: `{ heading: { en, id } }` (ADR 0028).
describe('localized groups (#540)', () => {
  const groupFields = {
    seo: f.group({
      localized: true,
      fields: {
        line: f.row({ fields: { heading: f.text() } }),
        owner: f.relationship({ relationTo: ['authors', 'teams'] }),
        social: f.group({ fields: { handle: f.text() } }),
        links: f.array({ fields: { label: f.text() } }),
      },
    }),
  }
  const owner = { relationTo: 'authors', value: 1 }
  const stored = {
    heading: { en: 'A', id: 'B' },
    owner: { en: owner, id: null },
    social: { handle: { en: '@a', id: '@b' } },
    links: { en: [{ id: 'r1', label: 'one' }], id: [] },
  }
  const merge = (original: unknown, incoming: unknown, locale: string) =>
    mergeDraftLocaleData(groupFields, { seo: original }, { seo: incoming }, locale, 'en').seo
  const project = (seo: unknown, locale: string, fallbackLocale?: false) =>
    projectCanonicalDoc({ seo }, groupFields, { locale, fallbackLocale, defaultLocale: 'en' }).seo

  it('merges an edit into each field and keeps the other locale', () => {
    const incoming = {
      heading: 'C',
      owner: { relationTo: 'teams', value: 2 },
      social: { handle: '@c' },
      links: [{ id: 'r2', label: 'dua' }],
    }
    expect(merge(stored, incoming, 'id')).toEqual({
      heading: { en: 'A', id: 'C' },
      owner: { en: owner, id: { relationTo: 'teams', value: 2 } },
      social: { handle: { en: '@a', id: '@c' } },
      links: { en: [{ id: 'r1', label: 'one' }], id: [{ id: 'r2', label: 'dua' }] },
    })
    expect(merge(null, { heading: 'C' }, 'id')).toEqual({ heading: { id: 'C' } })
  })

  it('clears only the edited locale when the group is set to null', () => {
    expect(merge(stored, null, 'id')).toEqual({
      heading: { en: 'A', id: null },
      owner: { en: owner, id: null },
      social: { handle: { en: '@a', id: null } },
      links: { en: [{ id: 'r1', label: 'one' }], id: [] },
    })
  })

  it('keeps locales a locale=all write does not mention', () => {
    expect(merge(stored, { heading: { id: 'C' } }, 'all')).toEqual({
      ...stored,
      heading: { en: 'A', id: 'C' },
    })
  })

  it('projects one locale, falling back per field, and is idempotent', () => {
    const en = {
      heading: 'A',
      owner,
      social: { handle: '@a' },
      links: [{ id: 'r1', label: 'one' }],
    }
    expect(project(stored, 'en')).toEqual(en)
    expect(project(en, 'en')).toEqual(en)
    expect(project(stored, 'id')).toMatchObject({ heading: 'B', owner, social: { handle: '@b' } })
    expect(project(stored, 'id', false)).toMatchObject({ heading: 'B', owner: null })
    expect(project(null, 'en')).toBeNull()
  })

  it('repairs drafts saved with the locale around the fields, letting that newer edit win', () => {
    const broken = { ...stored, id: { heading: 'New', social: { handle: '@new' } } }
    const repaired = {
      ...stored,
      heading: { en: 'A', id: 'New' },
      social: { handle: { en: '@a', id: '@new' } },
    }
    expect(project(broken, 'all')).toEqual(repaired)
    expect(project(broken, 'en')).toMatchObject({ heading: 'A' })
    expect(project(broken, 'id')).toMatchObject({ heading: 'New' })
    expect(merge(broken, { heading: 'EN' }, 'en')).toEqual({
      ...repaired,
      heading: { en: 'EN', id: 'New' },
    })
    expect(project({ en: { heading: 'A' }, id: { heading: 'B' } }, 'all')).toEqual({
      heading: { en: 'A', id: 'B' },
    })
  })

  it('does not mistake a field that left the config for a locale', () => {
    const seo = { heading: { en: 'A' }, removed: { en: 'x', id: 'y' } }
    expect(project(seo, 'all')).toEqual(seo)
  })
})
