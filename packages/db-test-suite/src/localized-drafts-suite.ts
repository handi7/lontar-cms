import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  collection,
  defineConfig,
  fields as f,
  getLontar,
  global,
  type DatabaseAdapter,
  type DocumentData,
  type LontarClient,
} from '@lontar/core'
import { findDrizzleKitBin } from './drizzle-kit'
import type { ConformanceSuiteContext, TestDatabaseHandle } from './types'

// A localized group has one column per field and locale, while its drafts live in a JSON
// snapshot. These tests take content through both, so a difference in shape loses data (#540).

const seoFields = {
  heading: f.text(),
  location: f.point(),
  owner: f.relationship({ relationTo: ['authors', 'teams'] }),
  social: f.group({ fields: { handle: f.text() } }),
}

const authors = collection({ slug: 'authors', fields: { name: f.text() } })
const teams = collection({ slug: 'teams', fields: { name: f.text() } })
const articles = collection({
  slug: 'articles',
  versions: { drafts: true },
  fields: {
    title: f.text(),
    seo: f.group({ localized: true, fields: seoFields }),
    body: f.group({
      localized: true,
      fields: {
        intro: f.richText(),
        reviewers: f.relationship({ relationTo: 'authors', hasMany: true }),
      },
    }),
  },
})
const footer = global({
  slug: 'footer',
  versions: { drafts: true },
  fields: { seo: f.group({ localized: true, fields: seoFields }) },
})

// Every kind of column a localized field can have (#541).
const everyField = {
  note: f.text(),
  title: f.text({ localized: true }),
  kind: f.select({ options: ['a', 'b'], localized: true }),
  code: f.code({ localized: true }),
  count: f.number({ localized: true }),
  active: f.checkbox({ localized: true }),
  day: f.date({ localized: true }),
  tags: f.text({ hasMany: true, localized: true }),
  meta: f.json({ localized: true }),
  place: f.point({ localized: true }),
  intro: f.richText({ localized: true }),
  author: f.relationship({ relationTo: 'authors', localized: true }),
  owner: f.relationship({ relationTo: ['authors', 'teams'], localized: true }),
  links: f.array({ localized: true, fields: { label: f.text() } }),
  rows: f.array({
    fields: {
      label: f.text({ localized: true }),
      kind: f.text(),
      url: f.text({ admin: { condition: { kind: 'link' } } }),
      day: f.date({ localized: true }),
      intro: f.richText({ localized: true }),
      author: f.relationship({ relationTo: 'authors', localized: true }),
      owner: f.relationship({ relationTo: ['authors', 'teams'], localized: true }),
      authors: f.relationship({ relationTo: 'authors', hasMany: true, localized: true }),
      cta: f.group({ localized: true, fields: { label: f.text() } }),
      links: f.array({ localized: true, fields: { label: f.text() } }),
      items: f.array({ fields: { label: f.text({ localized: true }) } }),
      line: f.row({ fields: { hint: f.text({ localized: true }) } }),
    },
  }),
  hero: f.group({ fields: { heading: f.text() } }),
  seo: f.group({ localized: true, fields: { heading: f.text(), size: f.number() } }),
}
const entries = collection({
  slug: 'entries',
  versions: { drafts: true },
  fields: {
    ...everyField,
    authors: f.relationship({ relationTo: 'authors', hasMany: true, localized: true }),
  },
})
const banner = global({ slug: 'banner', versions: { drafts: true }, fields: everyField })

const richText = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const en = {
  heading: 'Hello',
  location: [1.5, 2.5],
  owner: { relationTo: 'authors', value: 1 },
  social: { handle: '@en' },
}
const id = {
  heading: 'Halo',
  location: [3.5, 4.5],
  owner: { relationTo: 'teams', value: 1 },
  social: { handle: '@id' },
}

const enBody = { intro: richText('Hello'), reviewers: [1] }
const idBody = { intro: richText('Halo'), reviewers: [2, 1] }

// `secret` is hidden from everyone who is subject to access control, so a save by them has to put
// it back from the stored document (#544).
const hiddenFields = {
  title: f.text({ localized: true }),
  rows: f.array({
    fields: {
      label: f.text({ localized: true }),
      secret: f.text({ localized: true, access: { read: () => false, update: () => false } }),
    },
  }),
}
const seenByHooks: unknown[] = []
const hooks = {
  beforeValidate: [
    ({ data, originalDoc }: { data: DocumentData; originalDoc?: DocumentData }) => {
      seenByHooks.push(originalDoc?.title)
      return data
    },
  ],
  beforeChange: [
    ({ data, originalDoc }: { data: DocumentData; originalDoc?: DocumentData }) => {
      seenByHooks.push(originalDoc?.title)
      return data
    },
  ],
  afterChange: [
    ({ previousDoc }: { previousDoc?: DocumentData }) => {
      seenByHooks.push(previousDoc?.title)
    },
  ],
}
const everyone = { read: () => true, update: () => true }
const guardedPages = collection({
  slug: 'guarded-pages',
  versions: { drafts: true },
  access: everyone,
  hooks,
  fields: hiddenFields,
})
const guardedGlobals = ['guarded-live', 'guarded-draft', 'guarded-pending', 'guarded-all'].map(
  (slug) =>
    global({ slug, versions: { drafts: true }, access: everyone, hooks, fields: hiddenFields }),
)

const enRow = {
  id: 'r1',
  label: 'EN',
  kind: 'link',
  url: '/x',
  day: '2026-03-03T00:00:00.000Z',
  intro: richText('EN'),
  author: 1,
  owner: { relationTo: 'authors', value: 1 },
  authors: [1, 2],
  cta: { label: 'Go' },
  links: [{ id: 'k1', label: 'EN' }],
  items: [{ id: 'i1', label: 'EN' }],
  hint: 'EN',
}
const idRow = {
  ...enRow,
  label: 'ID',
  day: '2026-04-04T00:00:00.000Z',
  intro: richText('ID'),
  author: 2,
  owner: { relationTo: 'teams', value: 1 },
  authors: [2],
  cta: { label: 'Ayo' },
  links: [{ id: 'k2', label: 'ID' }],
  items: [{ id: 'i1', label: 'ID' }],
  hint: 'ID',
}

const enEntry = {
  title: 'EN',
  kind: 'a',
  code: '{"en":"1","id":"2"}',
  count: 1,
  active: true,
  day: '2026-01-01T00:00:00.000Z',
  tags: ['en'],
  meta: { en: 1 },
  place: [1, 2],
  intro: richText('EN'),
  author: 1,
  owner: { relationTo: 'authors', value: 1 },
  links: [{ id: 'l1', label: 'EN' }],
  rows: [enRow],
  seo: { heading: 'EN', size: 1 },
}
const idEntry = {
  title: 'ID',
  kind: 'b',
  code: '{"en":"3","id":"4"}',
  count: 2,
  active: false,
  day: '2026-02-02T00:00:00.000Z',
  tags: ['id'],
  meta: { id: 2 },
  place: [3, 4],
  intro: richText('ID'),
  author: 2,
  owner: { relationTo: 'teams', value: 1 },
  links: [{ id: 'l2', label: 'ID' }],
  rows: [idRow],
  seo: { heading: 'ID', size: 2 },
}

export function registerLocalizedDraftsConformanceSuite(context: ConformanceSuiteContext): void {
  describe(`${context.name}: drafts of localized groups (integration)`, () => {
    let testDb: TestDatabaseHandle
    let adapter: DatabaseAdapter
    let lontar: LontarClient
    let tempDir: string

    beforeAll(async () => {
      testDb = await context.setupTestDatabase()
      const localization = { locales: ['en', 'id'], defaultLocale: 'en' }
      adapter = context.createAdapter(testDb.url)
      const config = defineConfig({
        secret: 'a-very-long-secret-key-that-is-at-least-32-chars-long!',
        db: adapter,
        collections: [authors, teams, articles, entries, guardedPages],
        globals: [footer, banner, ...guardedGlobals],
        localization,
      })

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `lontar-drafts-${context.dialect}-`))
      const schemaFile = path.join(tempDir, 'schema.ts')
      const migrationsDir = path.join(tempDir, 'migrations')
      fs.writeFileSync(schemaFile, adapter.toSchemaFile(config), 'utf-8')
      execFileSync(process.execPath, [
        findDrizzleKitBin(),
        'generate',
        '--dialect',
        context.dialect,
        '--schema',
        schemaFile,
        '--out',
        migrationsDir,
      ])
      await adapter.migrate({ migrationsDir })
      lontar = await getLontar(config)
      await lontar.create('authors', { name: 'Ann' })
      await lontar.create('authors', { name: 'Budi' })
      await lontar.create('teams', { name: 'Core' })
    }, 30_000)

    afterAll(async () => {
      await (adapter as DatabaseAdapter & { close?: () => Promise<void> }).close?.()
      await testDb.teardown()
      fs.rmSync(tempDir, { recursive: true, force: true })
    })

    async function readSeo(articleId: number, locale: string, draft = false): Promise<unknown> {
      const doc = await lontar.findByID<DocumentData>('articles', { id: articleId, locale, draft })
      return doc?.seo
    }

    async function createPublished(): Promise<number> {
      const doc = await lontar.create<DocumentData>('articles', {
        data: { title: 'Post', seo: en, _status: 'published' },
        locale: 'en',
      })
      return Number(doc.id)
    }

    it('keeps both locales while a draft is pending and after publishing it', async () => {
      const articleId = await createPublished()
      await lontar.update('articles', articleId, { data: { seo: id }, locale: 'id', draft: true })

      expect(await readSeo(articleId, 'en', true)).toEqual(en)
      expect(await readSeo(articleId, 'id', true)).toEqual(id)
      expect(await readSeo(articleId, 'all', true)).toMatchObject({
        heading: { en: 'Hello', id: 'Halo' },
        social: { handle: { en: '@en', id: '@id' } },
      })
      expect(await readSeo(articleId, 'id')).toEqual(en)

      await lontar.publish('articles', articleId)
      expect(await readSeo(articleId, 'en')).toEqual(en)
      expect(await readSeo(articleId, 'id')).toEqual(id)
    })

    it('keeps rich text and hasMany relationships of both locales', async () => {
      const doc = await lontar.create<DocumentData>('articles', {
        data: { body: enBody, _status: 'published' },
        locale: 'en',
      })
      const articleId = Number(doc.id)
      const readBody = async (locale: string, draft = false): Promise<unknown> =>
        (await lontar.findByID<DocumentData>('articles', { id: articleId, locale, draft }))?.body
      await lontar.update('articles', articleId, {
        data: { body: idBody },
        locale: 'id',
        draft: true,
      })
      expect(await readBody('en', true)).toEqual(enBody)
      expect(await readBody('id', true)).toEqual(idBody)
      await lontar.publish('articles', articleId)
      expect(await readBody('en')).toEqual(enBody)
      expect(await readBody('id')).toEqual(idBody)
    })

    it('publishes a document that only ever was a draft', async () => {
      const doc = await lontar.create<DocumentData>('articles', {
        data: { seo: en },
        locale: 'en',
        draft: true,
      })
      const articleId = Number(doc.id)
      await lontar.update('articles', articleId, { data: { seo: id }, locale: 'id', draft: true })
      await lontar.publish('articles', articleId)
      expect(await readSeo(articleId, 'en')).toEqual(en)
      expect(await readSeo(articleId, 'id')).toEqual(id)
    })

    it('publishes and restores drafts saved in the shape used before the fix', async () => {
      const articleId = await createPublished()
      const stored = await adapter.findByID({ collection: articles, id: articleId, locale: 'all' })
      const broken = {
        ...stored,
        _status: 'draft',
        seo: { ...(stored?.seo as DocumentData), id },
      }
      const version = await adapter.saveVersion!({
        collection: articles,
        parentId: articleId,
        snapshot: broken,
        status: 'draft',
        autosave: false,
      })
      expect(await readSeo(articleId, 'en', true)).toEqual(en)
      expect(await readSeo(articleId, 'id', true)).toEqual(id)

      await lontar.publish('articles', articleId)
      expect(await readSeo(articleId, 'id')).toEqual(id)

      await lontar.update('articles', articleId, {
        data: { seo: { heading: 'Lain' }, _status: 'published' },
        locale: 'id',
      })
      await lontar.restoreVersion('articles', articleId, version.id, { draft: false })
      expect(await readSeo(articleId, 'en')).toEqual(en)
      expect(await readSeo(articleId, 'id')).toEqual(id)
    })

    it('keeps both locales of a global', async () => {
      const read = async (locale: string, draft = false) =>
        (await lontar.findGlobal<DocumentData>('footer', { locale, draft }))?.seo
      await lontar.updateGlobal('footer', {
        data: { seo: en, _status: 'published' },
        locale: 'en',
      })
      await lontar.updateGlobal('footer', { data: { seo: id }, locale: 'id', draft: true })
      expect(await read('en', true)).toEqual(en)
      expect(await read('id', true)).toEqual(id)
      await lontar.publishGlobal('footer')
      expect(await read('en')).toEqual(en)
      expect(await read('id')).toEqual(id)
    })

    describe('a document that was never published (#541)', () => {
      const readEntry = (entryId: number, locale: string, draft = true) =>
        lontar.findByID<DocumentData>('entries', {
          id: entryId,
          locale,
          fallbackLocale: false,
          draft,
        })
      const en = { ...enEntry, authors: [1] }
      const id = { ...idEntry, authors: [2, 1] }

      async function createEntry(): Promise<number> {
        const doc = await lontar.create<DocumentData>('entries', {
          data: { ...en, note: 'first' },
          locale: 'en',
          draft: true,
        })
        const entryId = Number(doc.id)
        await lontar.update('entries', entryId, { data: id, locale: 'id', draft: true })
        return entryId
      }

      it('keeps every field that a draft update leaves out', async () => {
        const entryId = await createEntry()
        for (const locale of ['id', 'en', 'id']) {
          const saved = await lontar.update<DocumentData>('entries', entryId, {
            data: { note: `by ${locale}` },
            locale,
            draft: true,
          })
          expect(saved).toMatchObject({ ...(locale === 'en' ? en : id), note: `by ${locale}` })
          for (const draft of [true, false]) {
            const read = draft
              ? (loc: string) => readEntry(entryId, loc)
              : (loc: string) =>
                  adapter.findByID({
                    collection: entries,
                    id: entryId,
                    locale: loc,
                    fallbackLocale: false,
                  })
            expect(await read('en')).toMatchObject({ ...en, note: `by ${locale}` })
            expect(await read('id')).toMatchObject({ ...id, note: `by ${locale}` })
          }
        }

        await lontar.publish('entries', entryId)
        expect(await readEntry(entryId, 'en', false)).toMatchObject(en)
        expect(await readEntry(entryId, 'id', false)).toMatchObject(id)
      })

      it('merges a partial group and clears only the edited locale', async () => {
        const entryId = await createEntry()
        await lontar.update('entries', entryId, {
          data: { seo: { heading: 'Baru' }, title: null, tags: [] },
          locale: 'id',
          draft: true,
        })
        expect(await readEntry(entryId, 'en')).toMatchObject(en)
        expect(await readEntry(entryId, 'id')).toMatchObject({
          ...id,
          title: null,
          tags: [],
          seo: { heading: 'Baru', size: 2 },
        })
      })

      it('replaces rows as they are sent and keeps their other locales', async () => {
        const entryId = await createEntry()
        const sent = { id: 'r1', kind: 'text', label: 'Baru', author: 1, cta: { label: 'Mari' } }
        const save = (locale: string, row: DocumentData) =>
          lontar.update<DocumentData>('entries', entryId, {
            data: { rows: [row] },
            locale,
            draft: true,
          })
        // The condition of `url` no longer holds, so its old value must not come back.
        const saved = await save('id', { ...sent, url: '/hidden' })
        const { url: _url, ...kept } = (saved.rows as DocumentData[])[0]!
        expect(_url ?? null).toBeNull()
        expect(kept).toMatchObject(sent)
        for (const draft of [true, false]) {
          const read = async (locale: string) => {
            const doc = draft
              ? await readEntry(entryId, locale)
              : await adapter.findByID({
                  collection: entries,
                  id: entryId,
                  locale,
                  fallbackLocale: false,
                })
            return (doc?.rows as DocumentData[])[0]!
          }
          expect(await read('id')).toMatchObject(sent)
          expect((await read('id')).url ?? null).toBeNull()
          expect(await read('en')).toMatchObject({
            kind: 'text',
            label: 'EN',
            author: 1,
            cta: { label: 'Go' },
          })
        }
      })

      it('clears groups and rows that are set to null', async () => {
        const entryId = await createEntry()
        await lontar.update('entries', entryId, {
          data: { hero: { heading: 'H' } },
          locale: 'en',
          draft: true,
        })
        expect(await readEntry(entryId, 'id')).toMatchObject({ hero: { heading: 'H' } })
        await lontar.update('entries', entryId, {
          data: { hero: null, rows: null },
          locale: 'id',
          draft: true,
        })
        for (const locale of ['en', 'id']) {
          const doc = await readEntry(entryId, locale)
          expect(doc?.hero).toBeNull()
          expect(doc?.rows ?? []).toEqual([])
        }
      })

      it('keeps the other locale of rows that are saved without a draft', async () => {
        const entryId = await createEntry()
        await lontar.publish('entries', entryId)
        await lontar.update('entries', entryId, {
          data: { rows: [{ ...idRow, label: 'Langsung', links: [], cta: { label: 'Mari' } }] },
          locale: 'id',
        })
        expect(await readEntry(entryId, 'en', false)).toMatchObject({ rows: [enRow] })
        expect(await readEntry(entryId, 'id', false)).toMatchObject({
          rows: [{ ...idRow, label: 'Langsung', links: [], cta: { label: 'Mari' } }],
        })

        await lontar.update('entries', entryId, {
          data: { rows: [{ ...idRow, cta: null }] },
          locale: 'id',
        })
        expect(await readEntry(entryId, 'en', false)).toMatchObject({ rows: [enRow] })
        expect(await readEntry(entryId, 'id', false)).toMatchObject({
          rows: [{ cta: { label: null } }],
        })
      })

      it('keeps the pending draft of every locale after unpublishing', async () => {
        const entryId = await createEntry()
        await lontar.publish('entries', entryId)
        for (const locale of ['en', 'id']) {
          await lontar.update('entries', entryId, {
            data: { title: `Pending ${locale}` },
            locale,
            draft: true,
          })
        }
        await lontar.unpublish('entries', entryId)
        await lontar.update('entries', entryId, { data: { note: 'x' }, locale: 'id', draft: true })
        expect(await readEntry(entryId, 'en')).toMatchObject({ ...en, title: 'Pending en' })
        expect(await readEntry(entryId, 'id')).toMatchObject({ ...id, title: 'Pending id' })
      })

      it('keeps both locales when they are saved at the same time', async () => {
        const entryId = await createEntry()
        await Promise.all(
          ['en', 'id'].map((locale) =>
            lontar.update('entries', entryId, {
              data: { title: `Same time ${locale}` },
              locale,
              draft: true,
            }),
          ),
        )
        expect((await readEntry(entryId, 'en'))?.title).toBe('Same time en')
        expect((await readEntry(entryId, 'id'))?.title).toBe('Same time id')
      })

      it('keeps every field of a global', async () => {
        const read = (locale: string) =>
          lontar.findGlobal<DocumentData>('banner', { locale, fallbackLocale: false, draft: true })
        await lontar.updateGlobal('banner', { data: enEntry, locale: 'en', draft: true })
        await lontar.updateGlobal('banner', { data: idEntry, locale: 'id', draft: true })
        for (const locale of ['id', 'en']) {
          const saved = await lontar.updateGlobal<DocumentData>('banner', {
            data: { note: locale },
            locale,
            draft: true,
          })
          expect(saved).toMatchObject(locale === 'en' ? enEntry : idEntry)
          expect(await read('en')).toMatchObject(enEntry)
          expect(await read('id')).toMatchObject(idEntry)
        }
      })

      it('repairs rows and drafts that were damaged before the fix', async () => {
        const entryId = await createEntry()
        const row = (await adapter.findByID({
          collection: entries,
          id: entryId,
          locale: 'all',
        })) as DocumentData
        // References and lists inside rows were lost for good, so only text is checked there.
        const labels = (row.rows as DocumentData[]).map(({ id, label }) => ({ id, label }))
        // What the old merge wrote: whole locale dictionaries in the columns of one locale.
        const damaged = {
          title: row.title,
          kind: row.kind,
          tags: row.tags,
          intro: { ...(row.intro as DocumentData), ...idEntry.intro },
          rows: labels,
          seo: { heading: (row.seo as DocumentData).heading },
        }
        for (let save = 0; save < 2; save++) {
          await adapter.update({ collection: entries, id: entryId, data: damaged, locale: 'id' })
        }
        // MySQL stored text dictionaries as "[object Object]", so their content is gone there.
        const text = (value: string) => (context.dialect === 'mysql' ? null : value)
        const repaired = {
          ...id,
          title: text('ID'),
          kind: text('b'),
          rows: [{ id: 'r1', label: 'ID' }],
          seo: { heading: text('ID'), size: 2 },
        }
        const readRow = (locale: string) =>
          adapter.findByID({ collection: entries, id: entryId, locale, fallbackLocale: false })
        expect(await readRow('en')).toMatchObject({ ...en, rows: [{ id: 'r1', label: 'EN' }] })
        expect(await readRow('id')).toMatchObject(repaired)

        await adapter.saveVersion!({
          collection: entries,
          parentId: entryId,
          snapshot: {
            ...row,
            title: {
              en: 'EN',
              id: context.dialect === 'mysql' ? '[object Object]' : JSON.stringify(row.title),
            },
            intro: { ...(row.intro as DocumentData), id: damaged.intro },
          },
          status: 'draft',
          autosave: false,
        })
        expect(await readEntry(entryId, 'id')).toMatchObject({ ...id, title: text('ID') })
        await lontar.publish('entries', entryId)
        expect(await readEntry(entryId, 'en', false)).toMatchObject(en)
        expect(await readEntry(entryId, 'id', false)).toMatchObject({ ...id, title: text('ID') })
      })
    })

    describe.each(['collection', 'global'] as const)('restricted saves of a %s (#544)', (kind) => {
      interface Target {
        save: (data: DocumentData, options: DocumentData) => Promise<unknown>
        read: () => Promise<DocumentData | null>
      }
      const page = (label: unknown, secret?: unknown) => ({
        title: label,
        rows: [{ id: 'r1', label, ...(secret === undefined ? {} : { secret }) }],
      })

      async function createTarget(slug: string, options: DocumentData): Promise<Target> {
        if (kind === 'global') {
          const target = guardedGlobals.find((entry) => entry.slug === slug)!
          await lontar.updateGlobal(slug, { data: page('EN', 'sEN'), locale: 'en', ...options })
          await lontar.updateGlobal(slug, { data: page('ID', 'sID'), locale: 'id', ...options })
          return {
            save: (data, saveOptions) => lontar.updateGlobal(slug, { data, ...saveOptions }),
            read: () =>
              lontar.findGlobal<DocumentData>(target.slug, { locale: 'all', draft: true }),
          }
        }
        const doc = await lontar.create<DocumentData>('guarded-pages', {
          data: page('EN', 'sEN'),
          locale: 'en',
          ...options,
        })
        const pageId = Number(doc.id)
        await lontar.update('guarded-pages', pageId, {
          data: page('ID', 'sID'),
          locale: 'id',
          ...options,
        })
        return {
          save: (data, saveOptions) =>
            lontar.update('guarded-pages', pageId, { data, ...saveOptions }),
          read: () =>
            lontar.findByID<DocumentData>('guarded-pages', {
              id: pageId,
              locale: 'all',
              draft: true,
            }),
        }
      }

      it.each([
        ['published content', 'guarded-live', false, false],
        ['a draft that was never published', 'guarded-draft', true, true],
        ['a new draft of published content', 'guarded-pending', false, true],
      ])('keeps hidden translations in %s', async (_name, slug, startsAsDraft, draft) => {
        const target = await createTarget(slug, { draft: startsAsDraft })
        seenByHooks.length = 0
        await target.save(page('ID2'), { locale: 'id', draft, overrideAccess: false })
        expect(seenByHooks).toEqual(['ID', 'ID', 'ID'])
        await target.save(page('EN2'), { locale: 'en', draft, overrideAccess: false })
        expect(await target.read()).toMatchObject({
          title: { en: 'EN2', id: 'ID2' },
          rows: [{ label: { en: 'EN2', id: 'ID2' }, secret: { en: 'sEN', id: 'sID' } }],
        })
      })

      it('keeps hidden translations when every locale is saved at once', async () => {
        const target = await createTarget('guarded-all', { draft: false })
        const both = { en: 'EN2', id: 'ID2' }
        await target.save(page(both), { locale: 'all', draft: false, overrideAccess: false })
        expect(await target.read()).toMatchObject({
          rows: [{ label: both, secret: { en: 'sEN', id: 'sID' } }],
        })
      })
    })
  })
}
