import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  collection,
  createLontar,
  defineConfig,
  fields as f,
  getLontar,
  global,
  type DatabaseAdapter,
  type DocumentData,
  type GlobalConfig,
  type LontarClient,
} from '@lontar/core'
import { findDrizzleKitBin } from './drizzle-kit'
import type { ConformanceSuiteContext, TestDatabaseHandle } from './types'

// `hasMany` relationships of a global live in junction tables, as they do for collections (#542).

const open = { read: () => true, create: () => true, update: () => true, delete: () => true }
const posts = collection({ slug: 'posts', access: open, fields: { title: f.text() } })
const pages = collection({ slug: 'pages', access: open, fields: { title: f.text() } })

const linkFields = {
  title: f.text(),
  links: f.relationship({ relationTo: 'posts', hasMany: true }),
  mixed: f.relationship({ relationTo: ['posts', 'pages'], hasMany: true }),
  nav: f.group({ fields: { items: f.relationship({ relationTo: 'posts', hasMany: true }) } }),
  line: f.row({ fields: { extra: f.relationship({ relationTo: 'posts', hasMany: true }) } }),
}
const menu = (slug: string): GlobalConfig => global({ slug, access: open, fields: linkFields })
const menus = ['menu', 'menu-first', 'menu-only-links', 'menu-rest', 'menu-depth'].map(menu)
const hookedMenu = global({
  slug: 'menu-hooked',
  fields: linkFields,
  hooks: {
    afterChange: [
      ({ doc }) => {
        if (doc.title === 'fail') throw new Error('rejected by hook')
      },
    ],
  },
})
const draftMenu = global({ slug: 'menu-draft', versions: { drafts: true }, fields: linkFields })
const localizedMenu = global({
  slug: 'menu-localized',
  versions: { drafts: true },
  fields: {
    links: f.relationship({ relationTo: 'posts', hasMany: true, localized: true }),
    nav: f.group({
      localized: true,
      fields: { items: f.relationship({ relationTo: ['posts', 'pages'], hasMany: true }) },
    }),
  },
})

const post = (value: number) => ({ relationTo: 'posts', value })
const page = (value: number) => ({ relationTo: 'pages', value })
const full = {
  title: 'Main',
  links: [3, 1, 2],
  mixed: [page(1), post(1)],
  nav: { items: [2, 1] },
  extra: [1],
}

export function registerGlobalHasManyConformanceSuite(context: ConformanceSuiteContext): void {
  describe(`${context.name}: hasMany relationships on globals (integration)`, () => {
    let testDb: TestDatabaseHandle
    let adapter: DatabaseAdapter
    let lontar: LontarClient
    let app: ReturnType<typeof createLontar>
    let tempDir: string

    beforeAll(async () => {
      testDb = await context.setupTestDatabase()
      adapter = context.createAdapter(testDb.url)
      const config = defineConfig({
        secret: 'a-very-long-secret-key-that-is-at-least-32-chars-long!',
        db: adapter,
        collections: [posts, pages],
        globals: [...menus, hookedMenu, draftMenu, localizedMenu],
        localization: { locales: ['en', 'id'], defaultLocale: 'en' },
      })

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `lontar-global-many-${context.dialect}-`))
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
      app = createLontar(config, { baseURL: 'http://localhost:3000' })
      for (const title of ['One', 'Two', 'Three']) await lontar.create('posts', { title })
      await lontar.create('pages', { title: 'Page' })
    }, 30_000)

    afterAll(async () => {
      await (adapter as DatabaseAdapter & { close?: () => Promise<void> }).close?.()
      await testDb.teardown()
      fs.rmSync(tempDir, { recursive: true, force: true })
    })

    const read = (slug: string, options: DocumentData = {}) =>
      lontar.findGlobal<DocumentData>(slug, options)

    it('stores every kind of hasMany relationship on the first save', async () => {
      const saved = await lontar.updateGlobal<DocumentData>('menu-first', { data: full })
      expect(saved).toMatchObject(full)
      expect(await read('menu-first')).toMatchObject(full)
    })

    it('reorders, clears, and keeps the relationships that a save leaves out', async () => {
      await lontar.updateGlobal('menu', { data: full })
      await lontar.updateGlobal('menu', { data: { links: [2, 3] } })
      expect(await read('menu')).toMatchObject({ ...full, links: [2, 3] })
      await lontar.updateGlobal('menu', { data: { title: 'Renamed' } })
      expect(await read('menu')).toMatchObject({ ...full, title: 'Renamed', links: [2, 3] })
      await lontar.updateGlobal('menu', { data: { links: [], mixed: [] } })
      expect(await read('menu')).toMatchObject({ links: [], mixed: [], nav: full.nav, extra: [1] })
    })

    it('saves a change that only touches relationships and updates updatedAt', async () => {
      const slug = 'menu-only-links'
      const before = await lontar.updateGlobal<DocumentData>(slug, { data: { title: 'Main' } })
      expect(before).toMatchObject({ links: [], mixed: [], nav: { items: [] } })
      await new Promise((resolve) => setTimeout(resolve, 1100))
      await lontar.updateGlobal(slug, { data: { links: [1] } })
      const after = await read(slug)
      expect(after).toMatchObject({ title: 'Main', links: [1] })
      expect(new Date(String(after?.updatedAt)).getTime()).toBeGreaterThan(
        new Date(String(before.updatedAt)).getTime(),
      )
    })

    it('populates the related documents with depth', async () => {
      await lontar.updateGlobal('menu-depth', { data: full })
      expect(await read('menu-depth', { depth: 1 })).toMatchObject({
        links: [{ title: 'Three' }, { title: 'One' }, { title: 'Two' }],
        mixed: [{ value: { title: 'Page' } }, { value: { title: 'One' } }],
        nav: { items: [{ title: 'Two' }, { title: 'One' }] },
      })
    })

    it('rolls the relationships back when the save fails', async () => {
      await lontar.updateGlobal('menu-hooked', { data: full })
      await expect(
        lontar.updateGlobal('menu-hooked', { data: { title: 'fail', links: [], mixed: [] } }),
      ).rejects.toThrow('rejected by hook')
      expect(await read('menu-hooked')).toMatchObject(full)
    })

    it('publishes, unpublishes and restores them', async () => {
      const slug = 'menu-draft'
      await lontar.updateGlobal(slug, { data: { ...full, _status: 'published' }, draft: false })
      await lontar.updateGlobal(slug, { data: { links: [2], mixed: [] }, draft: true })
      expect(await read(slug)).toMatchObject(full)
      expect(await read(slug, { draft: true })).toMatchObject({ ...full, links: [2], mixed: [] })

      await lontar.publishGlobal(slug)
      expect(await read(slug)).toMatchObject({ ...full, links: [2], mixed: [] })
      await lontar.unpublishGlobal(slug)
      expect(await read(slug, { draft: true })).toMatchObject({ links: [2], nav: full.nav })

      const versions = await adapter.findVersions!({ global: draftMenu, parentId: 1, limit: 50 })
      const first = versions.docs.at(-1)!
      expect(first.snapshot).toMatchObject(full)
      await lontar.restoreGlobalVersion(slug, first.id, { draft: false })
      expect(await read(slug)).toMatchObject(full)
    })

    it('keeps the relationships of each locale apart', async () => {
      const slug = 'menu-localized'
      const en = { links: [1, 2], nav: { items: [page(1)] } }
      const id = { links: [3], nav: { items: [post(2), page(1)] } }
      const strict = (locale: string) => read(slug, { locale, fallbackLocale: false })
      await lontar.updateGlobal(slug, { data: en, locale: 'en', draft: false })
      expect(await strict('id')).toMatchObject({ links: [], nav: { items: [] } })
      expect(await read(slug, { locale: 'id' })).toMatchObject(en)

      await lontar.updateGlobal(slug, { data: id, locale: 'id', draft: false })
      expect(await strict('en')).toMatchObject(en)
      expect(await strict('id')).toMatchObject(id)
      expect(await read(slug, { locale: 'all' })).toMatchObject({
        links: { en: en.links, id: id.links },
        nav: { items: { en: en.nav.items, id: id.nav.items } },
      })

      await lontar.updateGlobal(slug, { data: { links: [2] }, locale: 'id', draft: true })
      await lontar.publishGlobal(slug)
      expect(await strict('en')).toMatchObject(en)
      expect(await strict('id')).toMatchObject({ ...id, links: [2] })
    })

    it('reads and writes them over REST', async () => {
      const url = '/api/globals/menu-rest'
      const send = (body: DocumentData) =>
        app.request(url, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      expect((await send(full)).status).toBe(200)
      expect(await (await app.request(url)).json()).toMatchObject(full)
      expect((await send({ links: ['not-an-id'] })).status).toBe(400)
      expect(await (await app.request(url)).json()).toMatchObject(full)
    })
  })
}
