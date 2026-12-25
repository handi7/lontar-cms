import {
  collection,
  defineConfig,
  fields as f,
  global,
  type Config,
  type DatabaseAdapter,
  type StorageAdapter,
} from '@lontar/core'

function memoryStorage(): StorageAdapter {
  const files = new Map<string, Buffer>()
  return {
    name: 'memory',
    upload: ({ filename, buffer }) => {
      files.set(filename, buffer)
      return Promise.resolve({ filename, url: `/api/media/file/${filename}` })
    },
    delete: (filename) => {
      files.delete(filename)
      return Promise.resolve()
    },
    getUrl: (filename) => `/api/media/file/${filename}`,
    read: (filename) => Promise.resolve(files.get(filename) ?? null),
  }
}

const signedIn = { create: ({ user }: { user: unknown }) => Boolean(user), read: () => true }

/** The config behind `lontar-types.ts` next to it. */
export function createTestConfig(db: DatabaseAdapter): Config {
  return defineConfig({
    secret: 'a-very-long-secret-key-that-is-at-least-32-chars-long!',
    db,
    storage: memoryStorage(),
    localization: { locales: ['en', 'id'], defaultLocale: 'en' },
    collections: [
      collection({
        slug: 'blog-posts',
        labels: { singular: 'Post' },
        access: signedIn,
        versions: { drafts: true },
        fields: {
          title: f.text({ required: true, maxLength: 20, localized: true }),
          views: f.number(),
          date: f.date(),
          author: f.relationship({ relationTo: 'authors' }),
          seo: f.group({ fields: { description: f.text() } }),
          links: f.array({ fields: { url: f.text({ required: true }) } }),
        },
      }),
      collection({
        slug: 'authors',
        access: signedIn,
        fields: {
          name: f.text({ required: true }),
          posts: f.join({ collection: 'blog-posts', on: 'author' }),
        },
      }),
      collection({
        slug: 'media',
        access: { ...signedIn, update: ({ user }) => Boolean(user) },
        upload: true,
        fields: {
          alt: f.text({ required: true }),
          year: f.number(),
          featured: f.checkbox(),
          taken: f.date(),
          tags: f.text({ hasMany: true }),
          place: f.point(),
          extra: f.json(),
          credit: f.group({ fields: { name: f.text() } }),
          links: f.array({ fields: { url: f.text({ required: true }) } }),
        },
      }),
    ],
    endpoints: [
      {
        name: 'echo',
        method: 'post',
        path: '/echo',
        apiKey: true,
        handler: async (c) =>
          c.json({ query: c.req.query('q') ?? null, body: await c.req.json<unknown>() }),
      },
      {
        name: 'empty',
        method: 'get',
        path: '/empty',
        apiKey: true,
        handler: (c) => c.body(null, 204),
      },
    ],
    globals: [
      global({
        slug: 'site-settings',
        access: { read: () => true, update: ({ user }) => Boolean(user) },
        versions: { drafts: true },
        fields: { siteName: f.text({ localized: true }) },
      }),
    ],
  })
}
