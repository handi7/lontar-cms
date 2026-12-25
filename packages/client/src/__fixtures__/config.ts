import {
  collection,
  defineConfig,
  fields as f,
  global,
  type Config,
  type DatabaseAdapter,
} from '@lontar/core'

const signedIn = { create: ({ user }: { user: unknown }) => Boolean(user), read: () => true }

/** The config behind `lontar-types.ts` next to it. */
export function createTestConfig(db: DatabaseAdapter): Config {
  return defineConfig({
    secret: 'a-very-long-secret-key-that-is-at-least-32-chars-long!',
    db,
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
    ],
    globals: [
      global({
        slug: 'site-settings',
        access: { read: () => true, update: ({ user }) => Boolean(user) },
        fields: { siteName: f.text({ localized: true }) },
      }),
    ],
  })
}
