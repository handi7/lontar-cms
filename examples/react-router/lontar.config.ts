import { collection, defineConfig, fields as f } from '@lontar/core'
import { mysqlAdapter } from '@lontar/db-mysql'
import { localStorage } from '@lontar/storage-local'

const media = collection({
  slug: 'media',
  labels: { singular: 'Media', plural: 'Media' },
  access: { read: () => true },
  upload: { sizes: { card: { width: 640 } } },
  fields: { alt: f.text({ required: true }) },
})

const posts = collection({
  slug: 'posts',
  labels: { singular: 'Post', plural: 'Posts' },
  admin: { useAsTitle: 'title', defaultColumns: ['title', '_status', 'updatedAt'] },
  access: { read: () => true },
  versions: { drafts: true },
  fields: {
    title: f.text({ required: true, maxLength: 120 }),
    slug: f.slug({ from: 'title', unique: true }),
    cover: f.upload({ relationTo: 'media' }),
    body: f.textarea(),
  },
})

export default defineConfig({
  secret: process.env.LONTAR_SECRET ?? 'dev-secret-change-me-at-least-32-characters',
  db: mysqlAdapter({
    url:
      process.env.DATABASE_URL ?? 'mysql://lontar:lontar@127.0.0.1:3306/lontar_test_react_router',
  }),
  storage: localStorage(),
  collections: [posts, media],
})
