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
        collections: [authors, teams, articles],
        globals: [footer],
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
  })
}
