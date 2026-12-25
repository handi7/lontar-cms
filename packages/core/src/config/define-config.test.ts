import { describe, expect, it } from 'vitest'
import { fakeAdapter, Posts, SECRET } from '../__fixtures__/posts'
import { block, fields as f } from '../fields'
import type { CollapsibleFieldOptions, RowFieldOptions, TabsFieldOptions } from '../fields/types'
import { defineConfig, LontarConfigError } from './define-config'
import type {
  CollectionConfig,
  CollectionWebhookConfig,
  WebhookConfig,
  WebhookEvent,
} from './types'

function notes(overrides: Partial<CollectionConfig> = {}): CollectionConfig {
  return { slug: 'notes', fields: { title: f.text() }, ...overrides }
}

function issuesOf(collections: CollectionConfig[]): readonly string[] {
  try {
    defineConfig({ secret: SECRET, db: fakeAdapter, collections })
  } catch (error) {
    if (error instanceof LontarConfigError) return error.issues
    throw error
  }
  return []
}

describe('defineConfig', () => {
  it('returns a valid config unchanged', () => {
    const config = { secret: SECRET, db: fakeAdapter, collections: [Posts] }
    expect(defineConfig(config)).toBe(config)
  })

  // `undefined` is what `secret: process.env.LONTAR_SECRET!` gives when the variable is unset.
  it.each([[''], [undefined]])('rejects a secret of %j', (secret) => {
    const run = () =>
      defineConfig({ secret: secret as string, db: fakeAdapter, collections: [Posts] })
    expect(run).toThrow('`secret` must be a non-empty string')
  })

  it('rejects a slug used twice', () => {
    expect(issuesOf([notes(), notes()])).toEqual([
      'collections.notes.slug: Collection slug "notes" is used twice.',
    ])
  })

  it.each(['Notes', 'blog_posts', '1notes', ''])('rejects the non-kebab-case slug %j', (slug) => {
    expect(issuesOf([notes({ slug })])).toEqual([expect.stringContaining('must be kebab-case')])
  })

  it('rejects a slug that collides with a fixed route', () => {
    expect(issuesOf([notes({ slug: 'globals' })])).toEqual([
      'collections.globals.slug: Collection slug "globals" is reserved.',
    ])
  })

  it('rejects slugs that collide with auth tables or fixed routes (#375)', () => {
    for (const slug of [
      'globals',
      'auth',
      'user',
      'session',
      'account',
      'verification',
      'apikey',
      'rate-limit',
      'ratelimit',
    ]) {
      expect(issuesOf([notes({ slug })])).toEqual([
        `collections.${slug}.slug: Collection slug "${slug}" is reserved.`,
      ])
    }
  })

  it('rejects collection slugs that generate colliding schema identifiers (#375)', () => {
    expect(issuesOf([notes({ slug: 'foo-1' }), notes({ slug: 'foo1' })])).toEqual([
      'collections.foo1.slug: Collection slug "foo1" generates identifier "foo1" which collides with "foo-1".',
    ])
  })

  it('allows non-colliding slugs containing api or limit', () => {
    expect(issuesOf([notes({ slug: 'api-keys' })])).toEqual([])
    expect(issuesOf([notes({ slug: 'rate-limits' })])).toEqual([])
  })

  it.each(['my-field', '2nd', 'has space'])('rejects the field name %j', (name) => {
    expect(issuesOf([notes({ fields: { [name]: f.text() } })])).toEqual([
      expect.stringContaining(`field name "${name}" must start with`),
    ])
  })

  it('rejects field names containing "__" (reserved as group-column separator)', () => {
    expect(issuesOf([notes({ fields: { weird__name: f.text() } })])).toEqual([
      'collections.notes.fields.weird__name: field name "weird__name" cannot contain "__" (reserved as the group-column separator).',
    ])
  })

  it('rejects nested field names containing "__" in groups, arrays, and blocks', () => {
    const collection = notes({
      fields: {
        seo: f.group({
          fields: {
            bad__subfield: f.text(),
          },
        }),
        gallery: f.array({
          fields: {
            img__alt: f.text(),
          },
        }),
        layout: f.blocks({
          blocks: [
            block({
              slug: 'hero',
              fields: {
                hero__title: f.text(),
              },
            }),
          ],
        }),
      },
    })
    expect(issuesOf([collection])).toEqual([
      'collections.notes.fields.seo.fields.bad__subfield: field name "bad__subfield" cannot contain "__" (reserved as the group-column separator).',
      'collections.notes.fields.gallery.fields.img__alt: field name "img__alt" cannot contain "__" (reserved as the group-column separator).',
      'collections.notes.fields.layout.blocks.hero.fields.hero__title: field name "hero__title" cannot contain "__" (reserved as the group-column separator).',
    ])
  })

  it.each(['id', '_status', 'createdAt', 'updatedAt'])(
    'rejects the system field name %j',
    (name) => {
      expect(issuesOf([notes({ fields: { [name]: f.text() } })])).toEqual([
        `collections.notes.fields.${name}: field name "${name}" is reserved for a system field.`,
      ])
    },
  )

  it('validates versions configuration on collections', () => {
    expect(issuesOf([notes({ versions: 'invalid' as never })])).toEqual([
      'collections.notes.versions: `versions` must be an object.',
    ])
    expect(issuesOf([notes({ versions: { drafts: 'yes' as never } })])).toEqual([
      'collections.notes.versions.drafts: versions.drafts must be a boolean or an object.',
    ])
    expect(issuesOf([notes({ versions: { autosave: true } })])).toEqual([
      'collections.notes.versions.autosave: versions.autosave requires drafts to be enabled.',
    ])
    expect(issuesOf([notes({ versions: { drafts: false, autosave: true } })])).toEqual([
      'collections.notes.versions.autosave: versions.autosave requires drafts to be enabled.',
    ])
    expect(issuesOf([notes({ versions: { drafts: true, autosave: { interval: 200 } } })])).toEqual([
      'collections.notes.versions.autosave.interval: autosave.interval must be an integer of at least 500ms.',
    ])
    expect(issuesOf([notes({ versions: { maxPerDoc: -1 } })])).toEqual([
      'collections.notes.versions.maxPerDoc: versions.maxPerDoc must be a non-negative integer.',
    ])
    expect(issuesOf([notes({ versions: { maxPerDoc: 1.5 } })])).toEqual([
      'collections.notes.versions.maxPerDoc: versions.maxPerDoc must be a non-negative integer.',
    ])
    expect(issuesOf([notes({ versions: { drafts: true, maxPerDoc: 10 } })])).toEqual([])
    expect(issuesOf([notes({ versions: { drafts: true, autosave: true } })])).toEqual([])
    expect(
      issuesOf([notes({ versions: { drafts: { autosave: { interval: 3000 } }, maxPerDoc: 10 } })]),
    ).toEqual([])
  })

  it('rejects field named "versions" when versions are enabled on a collection or global', () => {
    expect(
      issuesOf([notes({ versions: { drafts: true }, fields: { versions: f.text() } })]),
    ).toEqual([
      'collections.notes.fields.versions: field name "versions" is reserved when versions are enabled.',
    ])

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [],
        globals: [
          {
            slug: 'site-settings',
            versions: { drafts: true },
            fields: { versions: f.text() },
          },
        ],
      }),
    ).toThrow(
      'globals.site-settings.fields.versions: field name "versions" is reserved when versions are enabled.',
    )

    // Accepted when versions are NOT enabled
    expect(issuesOf([notes({ fields: { versions: f.text() } })])).toEqual([])
  })

  it('rejects admin options that name an unknown field', () => {
    const collection = notes({
      admin: { useAsTitle: 'heading', defaultColumns: ['title', 'body'] },
    })
    expect(issuesOf([collection])).toEqual([
      'collections.notes.admin.useAsTitle: admin.useAsTitle refers to unknown field "heading".',
      'collections.notes.admin.defaultColumns: admin.defaultColumns refers to unknown field "body".',
    ])
  })

  it('accepts admin options that name system fields', () => {
    const collection = notes({ admin: { useAsTitle: 'id', defaultColumns: ['id', 'createdAt'] } })
    expect(issuesOf([collection])).toEqual([])
  })

  it('accepts valid access functions', () => {
    const collection = notes({
      access: {
        read: () => true,
        create: ({ user }) => Boolean(user),
        update: () => false,
        delete: () => false,
      },
    })
    expect(issuesOf([collection])).toEqual([])
  })

  it('rejects access properties that are not functions', () => {
    const collection = notes({
      access: {
        // @ts-expect-error test invalid access property
        read: 'invalid',
        // @ts-expect-error test invalid access property
        delete: 123,
      },
    })
    expect(issuesOf([collection])).toEqual([
      'collections.notes.access.read: access.read must be a function.',
      'collections.notes.access.delete: access.delete must be a function.',
    ])
  })

  it('reports every problem in one error', () => {
    const run = () =>
      defineConfig({
        secret: '',
        db: fakeAdapter,
        collections: [notes({ slug: 'Notes', fields: { id: f.number() } })],
      })

    expect(run).toThrow(LontarConfigError)
    expect(run).toThrow(/secret[\s\S]*kebab-case[\s\S]*reserved for a system field/)
  })

  it('validates globals configuration', () => {
    const valid = defineConfig({
      secret: SECRET,
      db: fakeAdapter,
      collections: [notes()],
      globals: [
        {
          slug: 'header',
          fields: { title: f.text() },
          access: { read: () => true, update: () => true },
        },
      ],
    })
    expect(valid.globals).toBeDefined()

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          { slug: 'header', fields: { title: f.text() } },
          { slug: 'header', fields: { title: f.text() } },
        ],
      }),
    ).toThrow('globals.header.slug: Global slug "header" is used twice.')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes({ slug: 'header' })],
        globals: [{ slug: 'header', fields: { title: f.text() } }],
      }),
    ).toThrow('globals.header.slug: Global slug "header" collides with a collection slug.')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [{ slug: 'Header', fields: { title: f.text() } }],
      }),
    ).toThrow('must be kebab-case')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [{ slug: 'globals', fields: { title: f.text() } }],
      }),
    ).toThrow('globals.globals.slug: Global slug "globals" is reserved.')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [{ slug: 'apikey', fields: { title: f.text() } }],
      }),
    ).toThrow('globals.apikey.slug: Global slug "apikey" is reserved.')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [{ slug: 'rate-limit', fields: { title: f.text() } }],
      }),
    ).toThrow('globals.rate-limit.slug: Global slug "rate-limit" is reserved.')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes({ slug: 'site-1' })],
        globals: [{ slug: 'site1', fields: { title: f.text() } }],
      }),
    ).toThrow('Global slug "site1" generates identifier "site1" which collides with "site-1"')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [{ slug: 'header', fields: { id: f.text() } }],
      }),
    ).toThrow('reserved for a system field')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          {
            slug: 'header',
            fields: { title: f.text() },
            // @ts-expect-error invalid access function
            access: { read: 'invalid' },
          },
        ],
      }),
    ).toThrow('access.read must be a function')
  })

  it('rejects upload collection without storage adapter configured', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes({ upload: true })],
      }),
    ).toThrow('A collection has `upload` enabled, but no `storage` adapter was provided')
  })

  it('accepts upload collection when storage adapter is provided', () => {
    const mockStorage = {
      name: 'test-storage',
      upload: () => Promise.resolve({ filename: 'f', url: 'u' }),
      delete: () => Promise.resolve(),
      getUrl: () => 'u',
    }
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      storage: mockStorage,
      collections: [notes({ upload: true })],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('rejects upload collection fields that collide with upload system fields', () => {
    const mockStorage = {
      name: 'test-storage',
      upload: () => Promise.resolve({ filename: 'f', url: 'u' }),
      delete: () => Promise.resolve(),
      getUrl: () => 'u',
    }
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        storage: mockStorage,
        collections: [
          notes({
            upload: true,
            fields: {
              filename: f.text(),
            },
          }),
        ],
      }),
    ).toThrow('field name "filename" is reserved for an upload collection field')
  })

  it('rejects upload field targeting unknown collection', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              cover: f.upload({ relationTo: 'media' }),
            },
          }),
        ],
      }),
    ).toThrow('upload field "cover" refers to unknown collection "media"')
  })

  it('rejects upload field targeting collection without upload enabled', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            slug: 'posts',
            fields: {
              cover: f.upload({ relationTo: 'other' }),
            },
          }),
          notes({
            slug: 'other',
            fields: { title: f.text() },
          }),
        ],
      }),
    ).toThrow(
      'upload field "cover" refers to collection "other" which does not have upload enabled',
    )
  })

  it('accepts upload field targeting upload collection', () => {
    const mockStorage = {
      name: 'test-storage',
      upload: () => Promise.resolve({ filename: 'f', url: 'u' }),
      delete: () => Promise.resolve(),
      getUrl: () => 'u',
    }
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      storage: mockStorage,
      collections: [
        notes({
          slug: 'media',
          upload: true,
          admin: { useAsTitle: 'filename' },
        }),
        notes({
          slug: 'posts',
          fields: {
            cover: f.upload({ relationTo: 'media' }),
          },
        }),
      ],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('rejects text field with maxLength exceeding MySQL limit of 16383', () => {
    expect(issuesOf([notes({ fields: { title: f.text({ maxLength: 20000 }) } })])).toEqual([
      'collections.notes.fields.title.maxLength: text field "title" maxLength (20000) exceeds MySQL VARCHAR limit of 16383. Use a textarea field for longer text.',
    ])
  })

  it('rejects text field with negative or zero maxLength', () => {
    expect(issuesOf([notes({ fields: { title: f.text({ maxLength: 0 }) } })])).toEqual([
      'collections.notes.fields.title.maxLength: text field "title" maxLength must be a positive integer.',
    ])
    expect(issuesOf([notes({ fields: { title: f.text({ maxLength: -5 }) } })])).toEqual([
      'collections.notes.fields.title.maxLength: text field "title" maxLength must be a positive integer.',
    ])
  })

  it('rejects text field with negative minLength', () => {
    expect(issuesOf([notes({ fields: { title: f.text({ minLength: -1 }) } })])).toEqual([
      'collections.notes.fields.title.minLength: text field "title" minLength must be a non-negative integer.',
    ])
  })

  it('rejects text field where minLength exceeds maxLength', () => {
    expect(
      issuesOf([notes({ fields: { title: f.text({ minLength: 10, maxLength: 5 }) } })]),
    ).toEqual([
      'collections.notes.fields.title.minLength: text field "title" minLength (10) cannot be greater than maxLength (5).',
    ])
  })

  it('accepts valid text field with maxLength up to 16383', () => {
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [notes({ fields: { title: f.text({ maxLength: 16383 }) } })],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('validates global text fields for maxLength exceeding 16383', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          {
            slug: 'site-settings',
            fields: {
              tagline: f.text({ maxLength: 20000 }),
            },
          },
        ],
      }),
    ).toThrow(
      'globals.site-settings.fields.tagline.maxLength: text field "tagline" maxLength (20000) exceeds MySQL VARCHAR limit of 16383',
    )
  })

  it('allows maxLength exceeding 16383 on adapters without maxStringLength limit (e.g. Postgres)', () => {
    const postgresFakeAdapter = { ...fakeAdapter, name: 'postgres', maxStringLength: undefined }
    const config = {
      secret: SECRET,
      db: postgresFakeAdapter,
      collections: [notes({ fields: { title: f.text({ maxLength: 50000 }) } })],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('validates code field limits (ADR 0031)', () => {
    expect(issuesOf([notes({ fields: { snippet: f.code({ maxLength: 70000 }) } })])).toEqual([
      'collections.notes.fields.snippet.maxLength: code field "snippet" maxLength must be a positive integer up to 65535.',
    ])
    expect(issuesOf([notes({ fields: { snippet: f.code({ maxLength: 0 }) } })])).toEqual([
      'collections.notes.fields.snippet.maxLength: code field "snippet" maxLength must be a positive integer up to 65535.',
    ])
    expect(issuesOf([notes({ fields: { snippet: f.code({ minLength: -1 }) } })])).toEqual([
      'collections.notes.fields.snippet.minLength: code field "snippet" minLength must be a non-negative integer.',
    ])
    expect(
      issuesOf([notes({ fields: { snippet: f.code({ minLength: 20, maxLength: 10 }) } })]),
    ).toEqual([
      'collections.notes.fields.snippet.minLength: code field "snippet" minLength (20) cannot be greater than maxLength (10).',
    ])
    expect(
      issuesOf([
        notes({ fields: { snippet: f.code({ language: 'typescript', maxLength: 1000 }) } }),
      ]),
    ).toEqual([])
  })

  it('validates json field limits (ADR 0031)', () => {
    expect(issuesOf([notes({ fields: { data: f.json({ maxBytes: 2000000 }) } })])).toEqual([
      'collections.notes.fields.data.maxBytes: json field "data" maxBytes must be a positive integer up to 1048576 (1 MB).',
    ])
    expect(issuesOf([notes({ fields: { data: f.json({ maxBytes: 0 }) } })])).toEqual([
      'collections.notes.fields.data.maxBytes: json field "data" maxBytes must be a positive integer up to 1048576 (1 MB).',
    ])
    expect(issuesOf([notes({ fields: { data: f.json({ maxBytes: -10 }) } })])).toEqual([
      'collections.notes.fields.data.maxBytes: json field "data" maxBytes must be a positive integer up to 1048576 (1 MB).',
    ])
    expect(issuesOf([notes({ fields: { data: f.json({ maxBytes: 65536 }) } })])).toEqual([])
  })

  it('validates radio field options and layout (ADR 0031)', () => {
    expect(issuesOf([notes({ fields: { choice: f.radio({ options: [] }) } })])).toEqual([
      'collections.notes.fields.choice: radio field "choice" must have a non-empty options array.',
    ])
    expect(
      issuesOf([
        notes({
          fields: {
            choice: f.radio({
              options: ['a', 'b'],
              layout: 'diagonal' as unknown as 'horizontal',
            }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.choice.layout: radio field "choice" layout must be either "horizontal" or "vertical".',
    ])
    expect(
      issuesOf([
        notes({
          fields: {
            choice: f.radio({ options: ['a', 'b'], layout: 'horizontal' }),
          },
        }),
      ]),
    ).toEqual([])
  })

  it('validates point field defaultValue (ADR 0031)', () => {
    expect(
      issuesOf([
        notes({
          fields: {
            loc: f.point({ defaultValue: [100] as unknown as [number, number] }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.loc.defaultValue: point field "loc" defaultValue must be a 2-element tuple [longitude, latitude].',
    ])
    expect(
      issuesOf([
        notes({
          fields: {
            loc: f.point({ defaultValue: [-185, 20] }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.loc.defaultValue: point field "loc" defaultValue longitude must be a number between -180 and 180.',
    ])
    expect(
      issuesOf([
        notes({
          fields: {
            loc: f.point({ defaultValue: [100, 95] }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.loc.defaultValue: point field "loc" defaultValue latitude must be a number between -90 and 90.',
    ])
    expect(
      issuesOf([
        notes({
          fields: {
            loc: f.point({ defaultValue: [106.8456, -6.2088] }),
          },
        }),
      ]),
    ).toEqual([])
  })

  it('reports custom adapter name and limit when exceeding adapter maxStringLength', () => {
    const customAdapter = { ...fakeAdapter, name: 'custom-db', maxStringLength: 1000 }
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: customAdapter,
        collections: [notes({ fields: { title: f.text({ maxLength: 2000 }) } })],
      }),
    ).toThrow(
      'collections.notes.fields.title.maxLength: text field "title" maxLength (2000) exceeds custom-db VARCHAR limit of 1000',
    )
  })

  it('rejects collection pagination with non-positive defaultLimit or maxLimit', () => {
    expect(issuesOf([notes({ pagination: { defaultLimit: 0 } })])).toEqual([
      'collections.notes.pagination.defaultLimit: pagination.defaultLimit must be a positive integer.',
    ])
    expect(issuesOf([notes({ pagination: { maxLimit: -1 } })])).toEqual([
      'collections.notes.pagination.maxLimit: pagination.maxLimit must be a positive integer.',
    ])
    expect(issuesOf([notes({ pagination: { defaultLimit: 1.5 } })])).toEqual([
      'collections.notes.pagination.defaultLimit: pagination.defaultLimit must be a positive integer.',
    ])
  })

  it('rejects collection pagination when defaultLimit exceeds maxLimit', () => {
    expect(issuesOf([notes({ pagination: { defaultLimit: 50, maxLimit: 20 } })])).toEqual([
      'collections.notes.pagination.defaultLimit: pagination.defaultLimit (50) cannot be greater than pagination.maxLimit (20).',
    ])
  })

  it('rejects config-level pagination with invalid limits', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        pagination: { defaultLimit: 200, maxLimit: 50 },
        collections: [notes()],
      }),
    ).toThrow(
      'pagination.defaultLimit: pagination.defaultLimit (200) cannot be greater than pagination.maxLimit (50)',
    )
  })

  it('accepts valid collection and config pagination settings', () => {
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      pagination: { defaultLimit: 20, maxLimit: 100 },
      collections: [notes({ pagination: { defaultLimit: 15, maxLimit: 50 } })],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('rejects relationship field targeting unknown collection', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              author: f.relationship({ relationTo: 'users' }),
            },
          }),
        ],
      }),
    ).toThrow('relationship field "author" refers to unknown collection "users"')
  })

  it('accepts relationship field targeting existing collection', () => {
    const authors = notes({ slug: 'authors', fields: { name: f.text() } })
    const posts = notes({
      slug: 'posts',
      fields: {
        author: f.relationship({ relationTo: 'authors' }),
        coauthors: f.relationship({ relationTo: 'authors', hasMany: true }),
      },
    })
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [authors, posts],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('accepts self-referential relationship field', () => {
    const categories = notes({
      slug: 'categories',
      fields: {
        parent: f.relationship({ relationTo: 'categories' }),
      },
    })
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [categories],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('validates polymorphic relationship relationTo arrays', () => {
    const authors = notes({ slug: 'authors', fields: { name: f.text() } })
    const editors = notes({ slug: 'editors', fields: { name: f.text() } })

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          authors,
          notes({
            fields: {
              owner: { type: 'relationship', relationTo: [] },
            },
          }),
        ],
      }),
    ).toThrow('must specify at least one collection in "relationTo"')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          authors,
          notes({
            fields: {
              owner: f.relationship({ relationTo: ['authors', 'authors'] }),
            },
          }),
        ],
      }),
    ).toThrow('has duplicate collection "authors" in "relationTo"')

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          authors,
          notes({
            fields: {
              owner: f.relationship({ relationTo: ['authors', 'ghosts'] }),
            },
          }),
        ],
      }),
    ).toThrow('relationship field "owner" refers to unknown collection "ghosts"')

    const valid = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [
        authors,
        editors,
        notes({
          fields: {
            owner: f.relationship({ relationTo: ['authors', 'editors'] }),
            related: f.relationship({ relationTo: ['authors', 'editors'], hasMany: true }),
          },
        }),
      ],
    }
    expect(defineConfig(valid)).toBe(valid)
  })

  it('rejects global relationship field targeting unknown collection', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          {
            slug: 'site-settings',
            fields: {
              featuredAuthor: f.relationship({ relationTo: 'authors' }),
            },
          },
        ],
      }),
    ).toThrow(
      'globals.site-settings.fields.featuredAuthor: relationship field "featuredAuthor" refers to unknown collection "authors"',
    )
  })

  it('accepts global relationship field targeting existing collection', () => {
    const authors = notes({ slug: 'authors', fields: { name: f.text() } })
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [authors],
      globals: [
        {
          slug: 'site-settings',
          fields: {
            featuredAuthor: f.relationship({ relationTo: 'authors' }),
          },
        },
      ],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('validates global upload fields', () => {
    const mockStorage = {
      name: 'test-storage',
      upload: () => Promise.resolve({ filename: 'f', url: 'u' }),
      delete: () => Promise.resolve(),
      getUrl: () => 'u',
    }

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          {
            slug: 'site-settings',
            fields: {
              logo: f.upload({ relationTo: 'media' }),
            },
          },
        ],
      }),
    ).toThrow(
      'globals.site-settings.fields.logo: upload field "logo" refers to unknown collection "media"',
    )

    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes({ slug: 'other' })],
        globals: [
          {
            slug: 'site-settings',
            fields: {
              logo: f.upload({ relationTo: 'other' }),
            },
          },
        ],
      }),
    ).toThrow(
      'globals.site-settings.fields.logo: upload field "logo" refers to collection "other" which does not have upload enabled',
    )

    const validConfig = {
      secret: SECRET,
      db: fakeAdapter,
      storage: mockStorage,
      collections: [notes({ slug: 'media', upload: true })],
      globals: [
        {
          slug: 'site-settings',
          fields: {
            logo: f.upload({ relationTo: 'media' }),
          },
        },
      ],
    }
    expect(defineConfig(validConfig)).toBe(validConfig)
  })

  it('accepts slug field without from option (manual slug)', () => {
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [
        notes({
          fields: {
            slug: f.slug(),
          },
        }),
      ],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('accepts slug field with valid from option pointing to text-like fields', () => {
    const config = {
      secret: SECRET,
      db: fakeAdapter,
      collections: [
        notes({
          fields: {
            title: f.text(),
            slugFromText: f.slug({ from: 'title' }),
            summary: f.textarea(),
            slugFromTextarea: f.slug({ from: 'summary' }),
            contactEmail: f.email(),
            slugFromEmail: f.slug({ from: 'contactEmail' }),
            category: f.select({ options: ['tech', 'life'] }),
            slugFromSelect: f.slug({ from: 'category' }),
          },
        }),
      ],
    }
    expect(defineConfig(config)).toBe(config)
  })

  it('rejects slug field when from refers to unknown field', () => {
    expect(
      issuesOf([
        notes({
          fields: {
            title: f.text(),
            slug: f.slug({ from: 'nonexistent' }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.slug: slug field "slug" `from` refers to unknown field "nonexistent".',
    ])
  })

  it('rejects slug field when from refers to itself', () => {
    expect(
      issuesOf([
        notes({
          fields: {
            slug: f.slug({ from: 'slug' }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.slug: slug field "slug" cannot refer to itself in `from`.',
    ])
  })

  it('rejects slug field when from refers to a non-text field', () => {
    expect(
      issuesOf([
        notes({
          fields: {
            views: f.number(),
            slug: f.slug({ from: 'views' }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.slug: slug field "slug" `from` must refer to a text-like field, but "views" is of type "number".',
    ])

    expect(
      issuesOf([
        notes({
          fields: {
            isPublished: f.checkbox(),
            slug: f.slug({ from: 'isPublished' }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.slug: slug field "slug" `from` must refer to a text-like field, but "isPublished" is of type "checkbox".',
    ])

    expect(
      issuesOf([
        notes({
          fields: {
            originalSlug: f.slug(),
            slug: f.slug({ from: 'originalSlug' }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.slug: slug field "slug" `from` must refer to a text-like field, but "originalSlug" is of type "slug".',
    ])
  })

  it('validates slug fields in globals', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          {
            slug: 'site-settings',
            fields: {
              slug: f.slug({ from: 'missing' }),
            },
          },
        ],
      }),
    ).toThrow(
      'globals.site-settings.fields.slug: slug field "slug" `from` refers to unknown field "missing"',
    )
  })

  it('rejects nested containers deeper than 3 levels', () => {
    // Level 1: array, Level 2: group, Level 3: group, Level 4: group -> invalid!
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              l1: f.array({
                fields: {
                  l2: f.group({
                    fields: {
                      l3: f.group({
                        fields: {
                          l4: f.group({
                            fields: {
                              deep: f.text(),
                            },
                          }),
                        },
                      }),
                    },
                  }),
                },
              }),
            },
          }),
        ],
      }),
    ).toThrow('exceeds maximum nesting depth of 3')
  })

  it('validates array admin.rowLabel refers to a known subfield', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              items: f.array({
                admin: { rowLabel: 'nonexistent' },
                fields: {
                  title: f.text(),
                },
              }),
            },
          }),
        ],
      }),
    ).toThrow('admin.rowLabel refers to unknown field "nonexistent"')
  })

  it('rejects reserved subfield name "id" in nested containers', () => {
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              info: f.group({
                fields: {
                  id: f.text(),
                },
              }),
            },
          }),
        ],
      }),
    ).toThrow('field name "id" is reserved')
  })

  it('validates blocks fields (duplicate slugs, reserved subfield names, and depth)', () => {
    const hero1 = block({ slug: 'hero', fields: { title: f.text() } })
    const hero2 = block({ slug: 'hero', fields: { subtitle: f.text() } })

    // Duplicate slugs
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              layout: {
                type: 'blocks',
                blocks: [hero1, hero2],
              },
            },
          }),
        ],
      }),
    ).toThrow('duplicate block slug "hero"')

    // Reserved blockType name
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              layout: {
                type: 'blocks',
                blocks: [
                  {
                    slug: 'custom',
                    fields: {
                      blockType: f.text(),
                    },
                  },
                ],
              },
            },
          }),
        ],
      }),
    ).toThrow('field name "blockType" is reserved')

    // Reserved id name
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              layout: {
                type: 'blocks',
                blocks: [
                  {
                    slug: 'custom',
                    fields: {
                      id: f.text(),
                    },
                  },
                ],
              },
            },
          }),
        ],
      }),
    ).toThrow('field name "id" is reserved')

    // Target validation inside block subfields
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              layout: {
                type: 'blocks',
                blocks: [
                  {
                    slug: 'promo',
                    fields: {
                      featuredAuthor: f.relationship({ relationTo: 'unknown-authors' }),
                    },
                  },
                ],
              },
            },
          }),
        ],
      }),
    ).toThrow('refers to unknown collection "unknown-authors"')
  })

  it('validates admin.preview on collections and globals', () => {
    // Non-object preview
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            // @ts-expect-error invalid preview type
            admin: { preview: 'https://example.com' },
          }),
        ],
      }),
    ).toThrow('admin.preview must be an object')

    // Empty URL
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            admin: { preview: { url: '   ' } },
          }),
        ],
      }),
    ).toThrow('admin.preview.url must be a non-empty string')

    // Empty URL on global
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        globals: [
          {
            slug: 'site-settings',
            admin: { preview: { url: '' } },
            fields: { siteName: f.text() },
          },
        ],
      }),
    ).toThrow('admin.preview.url must be a non-empty string')

    // Valid preview on collection and global
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            admin: { preview: { url: 'https://example.com/posts/{slug}?preview=1' } },
          }),
        ],
        globals: [
          {
            slug: 'site-settings',
            admin: { preview: { url: '/api/preview/settings' } },
            fields: { siteName: f.text() },
          },
        ],
      }),
    ).not.toThrow()
  })

  it('validates webhooks configurations on root, collections, and globals', () => {
    // Non-array webhooks
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        webhooks: 'invalid' as unknown as readonly WebhookConfig[],
      }),
    ).toThrow('webhooks: webhooks must be an array')

    // Invalid URL
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        webhooks: [{ url: 'not-a-valid-url', events: ['publish'] }],
      }),
    ).toThrow('webhooks[0].url must be a valid http or https URL')

    // Empty events
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        webhooks: [{ url: 'https://example.com/webhook', events: [] }],
      }),
    ).toThrow('webhooks[0].events must be a non-empty array')

    // Invalid event name
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        webhooks: [
          {
            url: 'https://example.com/webhook',
            events: ['invalid-event' as unknown as WebhookEvent],
          },
        ],
      }),
    ).toThrow('webhooks[0].events contains invalid event "invalid-event"')

    // Unknown collection target on root
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        webhooks: [
          {
            url: 'https://example.com/webhook',
            collections: ['unknown-collection'],
            events: ['publish'],
          },
        ],
      }),
    ).toThrow('webhooks[0].collections refers to unknown collection "unknown-collection"')

    // Unknown global target on root
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        webhooks: [
          {
            url: 'https://example.com/webhook',
            globals: ['unknown-global'],
            events: ['update'],
          },
        ],
      }),
    ).toThrow('webhooks[0].globals refers to unknown global "unknown-global"')

    // Collection webhook specifying collections target
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            webhooks: [
              {
                url: 'https://example.com/webhook',
                collections: ['notes'],
                events: ['publish'],
              } as unknown as CollectionWebhookConfig,
            ],
          }),
        ],
      }),
    ).toThrow('collections.notes.webhooks[0]: webhooks[0] cannot specify "collections"')

    // Valid configurations
    expect(() =>
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            webhooks: [
              {
                url: 'https://example.com/collection-webhook',
                events: ['publish', 'unpublish'],
                secret: 'col-secret',
                includeDoc: true,
              },
            ],
          }),
        ],
        globals: [
          {
            slug: 'site-settings',
            fields: { name: f.text() },
            webhooks: [
              {
                url: 'https://example.com/global-webhook',
                events: ['update'],
              },
            ],
          },
        ],
        webhooks: [
          {
            url: 'https://example.com/root-webhook',
            collections: ['notes'],
            globals: '*',
            events: ['publish', 'change', 'delete'],
            secret: 'root-secret',
          },
        ],
      }),
    ).not.toThrow()
  })

  describe('auth validation', () => {
    it('accepts a valid auth roles configuration', () => {
      const config = {
        secret: SECRET,
        db: fakeAdapter,
        collections: [Posts],
        auth: {
          roles: ['admin', 'editor', 'author'] as const,
          defaultRole: 'author',
          adminRole: 'admin',
        },
      }
      expect(defineConfig(config)).toBe(config)
    })

    it('rejects auth if it is not an object', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: 'invalid' as unknown as undefined,
        }),
      ).toThrow('auth: `auth` must be an object.')
    })

    it('rejects empty roles array', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: [] },
        }),
      ).toThrow('auth.roles: `auth.roles` must contain at least one role.')
    })

    it('rejects duplicate roles in roles array', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: ['admin', 'admin'] },
        }),
      ).toThrow('auth.roles: Role "admin" is duplicated in auth.roles.')
    })

    it('rejects non-string or empty role values', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: ['admin', '   '] },
        }),
      ).toThrow('auth.roles: Each role in `auth.roles` must be a non-empty string.')
    })

    it('rejects defaultRole not in roles', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: ['admin', 'viewer'], defaultRole: 'editor' },
        }),
      ).toThrow('auth.defaultRole: Default role "editor" is not in auth.roles.')
    })

    it('requires defaultRole when editor is not in roles', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: ['admin', 'viewer'] },
        }),
      ).toThrow(
        'auth.defaultRole: Default role "editor" is not in auth.roles. Specify auth.defaultRole.',
      )
    })

    it('rejects adminRole not in roles', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: ['admin', 'editor'], adminRole: 'root' },
        }),
      ).toThrow('auth.adminRole: Admin role "root" is not in auth.roles.')
    })

    it('requires adminRole when admin is not in roles', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [Posts],
          auth: { roles: ['manager', 'editor'], defaultRole: 'editor' },
        }),
      ).toThrow('auth.adminRole: Admin role "admin" is not in auth.roles. Specify auth.adminRole.')
    })
  })

  describe('field access validation', () => {
    it('allows valid field access functions', () => {
      const config = {
        secret: SECRET,
        db: fakeAdapter,
        collections: [
          notes({
            fields: {
              secret: f.text({
                access: {
                  read: () => true,
                  create: () => false,
                  update: () => true,
                },
              }),
            },
          }),
        ],
      }
      expect(defineConfig(config)).toBe(config)
    })

    it('rejects field access when not an object', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [
            notes({
              fields: {
                secret: f.text({
                  // @ts-expect-error - testing invalid access type
                  access: 'invalid',
                }),
              },
            }),
          ],
        }),
      ).toThrow('collections.notes.fields.secret.access: field "secret" access must be an object.')
    })

    it('rejects unsupported access keys on fields', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [
            notes({
              fields: {
                secret: f.text({
                  access: {
                    // @ts-expect-error - testing invalid access key
                    delete: () => true,
                  },
                }),
              },
            }),
          ],
        }),
      ).toThrow(
        'collections.notes.fields.secret.access: field "secret" access does not support "delete". Only "read", "create", and "update" are supported.',
      )
    })

    it('rejects non-function access values on fields', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [
            notes({
              fields: {
                secret: f.text({
                  access: {
                    // @ts-expect-error - testing non-function access value
                    read: true,
                  },
                }),
              },
            }),
          ],
        }),
      ).toThrow(
        'collections.notes.fields.secret.access: field "secret" access.read must be a function.',
      )
    })

    it('validates access on nested fields in group, array, and blocks', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [
            notes({
              fields: {
                meta: f.group({
                  fields: {
                    internalNote: f.text({
                      access: {
                        // @ts-expect-error - testing invalid access
                        read: 123,
                      },
                    }),
                  },
                }),
              },
            }),
          ],
        }),
      ).toThrow(
        'collections.notes.fields.meta.fields.internalNote.access: field "internalNote" access.read must be a function.',
      )
    })
  })

  describe('localization', () => {
    it('accepts valid localization config with string codes and object locales', () => {
      const config = defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        localization: {
          locales: ['en', { code: 'id', label: 'Bahasa Indonesia' }],
          defaultLocale: 'en',
          fallback: true,
        },
        collections: [
          notes({
            fields: {
              title: f.text({ localized: true }),
            },
          }),
        ],
      })
      expect(config.localization?.defaultLocale).toBe('en')
    })

    it('rejects non-object localization', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          // @ts-expect-error - testing invalid localization type
          localization: 'en',
          collections: [notes()],
        }),
      ).toThrow('localization: `localization` must be an object.')
    })

    it('rejects non-array or empty locales', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          // @ts-expect-error - testing invalid locales
          localization: { locales: 'en', defaultLocale: 'en' },
          collections: [notes()],
        }),
      ).toThrow(
        'localization.locales: `localization.locales` must be an array of locale codes or locale objects.',
      )

      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: { locales: [], defaultLocale: 'en' },
          collections: [notes()],
        }),
      ).toThrow('localization.locales: `localization.locales` must contain at least one locale.')
    })

    it('rejects invalid locale codes', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: {
            locales: ['en_US', 'invalid-long-locale-code', ''],
            defaultLocale: 'en_US',
          },
          collections: [notes()],
        }),
      ).toThrow(
        'localization.locales: Locale code "en_US" is invalid. Codes must match format (e.g. "en", "id", "en-US", "zh-CN") and be at most 10 characters without underscores.',
      )
    })

    it('rejects duplicate locale codes', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: {
            locales: ['en', { code: 'en', label: 'English' }],
            defaultLocale: 'en',
          },
          collections: [notes()],
        }),
      ).toThrow('localization.locales: Duplicate locale code "en" in localization.locales.')
    })

    it('rejects missing or invalid defaultLocale', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          // @ts-expect-error - testing missing defaultLocale
          localization: { locales: ['en', 'id'] },
          collections: [notes()],
        }),
      ).toThrow(
        'localization.defaultLocale: `localization.defaultLocale` must be a non-empty string.',
      )

      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: { locales: ['en', 'id'], defaultLocale: 'fr' },
          collections: [notes()],
        }),
      ).toThrow('localization.defaultLocale: Default locale "fr" is not in localization.locales.')
    })

    it('rejects non-boolean fallback', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          // @ts-expect-error - testing non-boolean fallback
          localization: { locales: ['en'], defaultLocale: 'en', fallback: 'yes' },
          collections: [notes()],
        }),
      ).toThrow('localization.fallback: `localization.fallback` must be a boolean.')
    })

    it('rejects localized: true on field when localization is not configured', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [
            notes({
              fields: {
                title: f.text({ localized: true }),
              },
            }),
          ],
        }),
      ).toThrow(
        'collections.notes.fields.title: field "title" has localized: true, but localization is not configured in defineConfig({ localization: ... }).',
      )
    })

    it('rejects localized: true on subfield when array container is localized', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: { locales: ['en', 'id'], defaultLocale: 'en' },
          collections: [
            notes({
              fields: {
                items: f.array({
                  localized: true,
                  fields: {
                    title: f.text({ localized: true }),
                  },
                }),
              },
            }),
          ],
        }),
      ).toThrow(
        'collections.notes.fields.items.fields.title: field "title" cannot be localized because its parent container is already localized.',
      )
    })

    it('rejects localized: true on subfield when blocks container is localized', () => {
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: { locales: ['en', 'id'], defaultLocale: 'en' },
          collections: [
            notes({
              fields: {
                content: f.blocks({
                  localized: true,
                  blocks: [
                    block({
                      slug: 'hero',
                      fields: {
                        heading: f.text({ localized: true }),
                      },
                    }),
                  ],
                }),
              },
            }),
          ],
        }),
      ).toThrow(
        'collections.notes.fields.content.blocks.hero.fields.heading: field "heading" cannot be localized because its parent container is already localized.',
      )
    })

    it('allows localized: true on subfields when array or blocks container is not localized', () => {
      const config = defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        localization: { locales: ['en', 'id'], defaultLocale: 'en' },
        collections: [
          notes({
            fields: {
              items: f.array({
                fields: {
                  title: f.text({ localized: true }),
                },
              }),
              content: f.blocks({
                blocks: [
                  block({
                    slug: 'hero',
                    fields: {
                      heading: f.text({ localized: true }),
                    },
                  }),
                ],
              }),
            },
          }),
        ],
      })
      expect(config.collections[0]?.fields.items).toBeDefined()
    })
  })
})

describe('admin.component validation (#465)', () => {
  it('accepts a component key on leaf fields, including inside containers', () => {
    expect(
      issuesOf([
        notes({
          fields: {
            rating: f.number({ admin: { component: 'rating-stars' } }),
            seo: f.group({ fields: { score: f.number({ admin: { component: 'rating-stars' } }) } }),
            rows: f.array({ fields: { note: f.text({ admin: { component: 'note-input' } }) } }),
          },
        }),
      ]),
    ).toEqual([])
  })

  it.each([
    ['', 'non-empty string'],
    ['   ', 'non-empty string'],
    [42 as unknown as string, 'non-empty string'],
  ])('rejects the component value %j', (component, message) => {
    const issues = issuesOf([notes({ fields: { rating: f.number({ admin: { component } }) } })])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('field "rating"')
    expect(issues[0]).toContain(message)
  })

  it('rejects a component on group, array and blocks, naming the field', () => {
    const issues = issuesOf([
      notes({
        fields: {
          seo: f.group({ admin: { component: 'x' }, fields: { a: f.text() } } as never),
          rows: f.array({ admin: { component: 'x' }, fields: { a: f.text() } }),
          body: f.blocks({
            admin: { component: 'x' },
            blocks: [block({ slug: 'hero', fields: { a: f.text() } })],
          }),
        },
      }),
    ])
    expect(issues).toHaveLength(3)
    expect(issues.join('\n')).toMatch(/group field "seo" cannot set admin.component/)
    expect(issues.join('\n')).toMatch(/array field "rows" cannot set admin.component/)
    expect(issues.join('\n')).toMatch(/blocks field "body" cannot set admin.component/)
  })
})

describe('admin.dashboard validation (#466)', () => {
  function issuesOfAdmin(admin: unknown): readonly string[] {
    try {
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections: [notes()],
        admin: admin as never,
      })
    } catch (error) {
      if (error instanceof LontarConfigError) return error.issues
      throw error
    }
    return []
  }

  it('accepts widgets with and without a width', () => {
    expect(
      issuesOfAdmin({
        dashboard: { widgets: [{ component: 'a' }, { component: 'b', width: 'half' }] },
      }),
    ).toEqual([])
  })

  it('accepts an empty admin block and empty widgets', () => {
    expect(issuesOfAdmin({})).toEqual([])
    expect(issuesOfAdmin({ dashboard: {} })).toEqual([])
    expect(issuesOfAdmin({ dashboard: { widgets: [] } })).toEqual([])
  })

  it.each([
    ['admin is not an object', 'nope', 'admin must be an object'],
    ['dashboard is not an object', { dashboard: 3 }, 'admin.dashboard must be an object'],
    ['widgets is not an array', { dashboard: { widgets: {} } }, 'widgets must be an array'],
    [
      'a widget is not an object',
      { dashboard: { widgets: ['x'] } },
      'widgets[0]: each widget must be an object',
    ],
    ['component is missing', { dashboard: { widgets: [{}] } }, 'component must be a non-empty'],
    [
      'component is blank',
      { dashboard: { widgets: [{ component: '  ' }] } },
      'component must be a non-empty',
    ],
    [
      'width is unknown',
      { dashboard: { widgets: [{ component: 'a', width: 'third' }] } },
      'width must be "full" or "half"',
    ],
  ])('rejects when %s', (_name, admin, message) => {
    const issues = issuesOfAdmin(admin)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain(message)
  })

  it('names the widget by position', () => {
    const issues = issuesOfAdmin({
      dashboard: { widgets: [{ component: 'ok' }, { component: '' }] },
    })
    expect(issues[0]).toContain('widgets[1]')
  })
})

describe('admin.views validation (#467)', () => {
  const ok = { key: 'seo-audit', label: 'SEO audit', component: 'seo-audit' }

  function issuesOfViews(views: unknown, collections: CollectionConfig[] = [notes()]) {
    try {
      defineConfig({
        secret: SECRET,
        db: fakeAdapter,
        collections,
        admin: { views } as never,
      })
    } catch (error) {
      if (error instanceof LontarConfigError) return error.issues
      throw error
    }
    return []
  }

  it('accepts valid views, with and without access', () => {
    expect(
      issuesOfViews([ok, { ...ok, key: 'two', access: ({ user }: { user: unknown }) => !!user }]),
    ).toEqual([])
    expect(issuesOfViews([])).toEqual([])
  })

  it.each([
    ['views is not an array', {}, 'admin.views must be an array'],
    ['a view is not an object', ['x'], 'views[0]: each view must be an object'],
    ['key is missing', [{ ...ok, key: undefined }], 'key must be kebab-case'],
    ['key has uppercase', [{ ...ok, key: 'SeoAudit' }], 'key must be kebab-case'],
    ['key has a slash', [{ ...ok, key: 'a/b' }], 'key must be kebab-case'],
    ['key starts with a digit', [{ ...ok, key: '1a' }], 'key must be kebab-case'],
    ['label is blank', [{ ...ok, label: ' ' }], 'label must be a non-empty'],
    ['component is missing', [{ ...ok, component: undefined }], 'component must be a non-empty'],
    ['access is not a function', [{ ...ok, access: true }], 'access must be a function'],
  ])('rejects when %s', (_name, views, message) => {
    const issues = issuesOfViews(views)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain(message)
  })

  it('rejects a repeated key', () => {
    const issues = issuesOfViews([ok, { ...ok, label: 'Again' }])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('"seo-audit" is used twice')
  })

  it('rejects a collection slug "views" only when views are configured', () => {
    const views = notes({ slug: 'views' })
    const issues = issuesOfViews([ok], [views])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('Collection slug "views" conflicts with admin.views')

    expect(issuesOfViews([], [views])).toEqual([])
    expect(issuesOfViews(undefined, [views])).toEqual([])
  })

  it('validates hasMany scalar fields (text and number)', () => {
    // Valid text and number hasMany fields
    expect(
      issuesOf([
        notes({
          fields: {
            tags: f.text({
              hasMany: true,
              minRows: 1,
              maxRows: 10,
              defaultValue: ['a', 'b'],
            }),
            scores: f.number({
              hasMany: true,
              minRows: 0,
              maxRows: 5,
              defaultValue: [1, 2],
            }),
          },
        }),
      ]),
    ).toEqual([])

    // Rejects array defaultValue when hasMany is not true
    expect(
      issuesOf([
        notes({
          fields: {
            title: f.text({
              defaultValue: ['a', 'b'],
            }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.title.defaultValue: text field "title" defaultValue cannot be an array when hasMany is not true.',
    ])

    // Rejects minRows / maxRows when hasMany is not true
    expect(
      issuesOf([
        notes({
          fields: {
            title: f.text({ minRows: 2 }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.title: text field "title" cannot set minRows or maxRows unless hasMany is true.',
    ])

    // Rejects non-array defaultValue when hasMany is true
    expect(
      issuesOf([
        notes({
          fields: {
            tags: f.text({
              hasMany: true,
              defaultValue: 'invalid',
            }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.tags.defaultValue: text field "tags" defaultValue must be an array when hasMany is true.',
    ])

    // Rejects minRows > maxRows
    expect(
      issuesOf([
        notes({
          fields: {
            tags: f.text({
              hasMany: true,
              minRows: 10,
              maxRows: 2,
            }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.tags.minRows: text field "tags" minRows (10) cannot be greater than maxRows (2).',
    ])

    // Rejects maxRows > 500
    expect(
      issuesOf([
        notes({
          fields: {
            tags: f.text({
              hasMany: true,
              maxRows: 501,
            }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.tags.maxRows: text field "tags" maxRows (501) exceeds maximum of 500.',
    ])

    // Rejects min > max on number
    expect(
      issuesOf([
        notes({
          fields: {
            rating: f.number({
              min: 10,
              max: 2,
            }),
          },
        }),
      ]),
    ).toEqual([
      'collections.notes.fields.rating.min: number field "rating" min (10) cannot be greater than max (2).',
    ])
  })

  describe('layout fields (tabs, row, collapsible)', () => {
    it('allows valid layout fields configuration and lets admin.useAsTitle name child field', () => {
      expect(
        issuesOf([
          notes({
            admin: { useAsTitle: 'title', defaultColumns: ['title', 'slug'] },
            fields: {
              main: f.tabs({
                tabs: [
                  {
                    label: 'General',
                    fields: {
                      nameRow: f.row({
                        fields: {
                          title: f.text({ required: true }),
                          slug: f.slug({ from: 'title' }),
                        },
                      }),
                    },
                  },
                  {
                    label: 'Advanced',
                    fields: {
                      details: f.collapsible({
                        label: 'Details',
                        fields: {
                          extraNote: f.textarea(),
                        },
                      }),
                    },
                  },
                ],
              }),
            },
          }),
        ]),
      ).toEqual([])
    })

    it('rejects duplicate field names across tabs in the same scope', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              content: f.tabs({
                tabs: [
                  { label: 'Tab 1', fields: { title: f.text() } },
                  { label: 'Tab 2', fields: { title: f.text() } },
                ],
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.content.tabs["Tab 2"].fields.title: duplicate field name "title" in the same scope (declared in field "content" -> tab "Tab 1" -> field "title" and field "content" -> tab "Tab 2" -> field "title").',
      ])
    })

    it('rejects field name in tab colliding with root sibling field', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              title: f.text(),
              content: f.tabs({
                tabs: [{ label: 'Tab 1', fields: { title: f.text() } }],
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.content.tabs["Tab 1"].fields.title: duplicate field name "title" in the same scope (declared in field "title" and field "content" -> tab "Tab 1" -> field "title").',
      ])
    })

    it('rejects child field colliding with layout container key', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              seo: f.collapsible({
                label: 'SEO',
                fields: {
                  seo: f.text(),
                },
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.seo: field name "seo" (field "seo" -> field "seo") collides with layout container "field "seo"".',
      ])
    })

    it('rejects layout field nesting depth exceeding 3', () => {
      // depth 4: tabs -> row -> collapsible -> row
      expect(
        issuesOf([
          notes({
            fields: {
              t: f.tabs({
                tabs: [
                  {
                    label: 'T1',
                    fields: {
                      r1: f.row({
                        fields: {
                          c1: f.collapsible({
                            label: 'C1',
                            fields: {
                              r2: f.row({
                                fields: {
                                  deepField: f.text(),
                                },
                              }),
                            },
                          }),
                        },
                      }),
                    },
                  },
                ],
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.t.tabs.T1.fields.r1.fields.c1.fields.r2: layout field "r2" (row) exceeds maximum layout nesting depth of 3.',
      ])
    })

    it('rejects localized: true on tabs, row, and collapsible', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              t: f.tabs({
                localized: true,
                tabs: [{ label: 'T', fields: { a: f.text() } }],
              } as unknown as TabsFieldOptions),
              r: f.row({
                localized: true,
                fields: { b: f.text() },
              } as unknown as RowFieldOptions),
              c: f.collapsible({
                label: 'C',
                localized: true,
                fields: { d: f.text() },
              } as unknown as CollapsibleFieldOptions),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.t: layout field "t" (tabs) cannot be localized. Set localized on its child fields instead.',
        'collections.notes.fields.r: layout field "r" (row) cannot be localized. Set localized on its child fields instead.',
        'collections.notes.fields.c: layout field "c" (collapsible) cannot be localized. Set localized on its child fields instead.',
      ])
    })

    it('rejects access on tabs, row, and collapsible', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              r: f.row({
                access: { read: () => true },
                fields: { a: f.text() },
              } as unknown as RowFieldOptions),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.r: layout field "r" (row) cannot declare access control. Set access on its child fields instead.',
      ])
    })

    it('rejects admin.component on layout fields', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              t: f.tabs({
                admin: { component: 'CustomTabs' },
                tabs: [{ label: 'T', fields: { a: f.text() } }],
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.t: tabs field "t" cannot set admin.component. It renders its nested fields; set the component on one of them instead.',
      ])
    })

    it('rejects empty tabs or invalid tab definitions', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              t1: f.tabs({ tabs: [] }),
              t2: f.tabs({
                tabs: [{ label: '', fields: {} }],
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.t1: tabs field "t1" must define at least one tab.',
        'collections.notes.fields.t2.tabs[0].label: tab 0 in tabs field "t2" must have a non-empty string "label".',
      ])
    })

    it('allows slug.from to reference a field in root or in another tab of the same scope', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              title: f.text({ required: true }),
              metaRow: f.row({
                fields: {
                  slug: f.slug({ from: 'title' }),
                },
              }),
            },
          }),
        ]),
      ).toEqual([])

      expect(
        issuesOf([
          notes({
            fields: {
              mainTabs: f.tabs({
                tabs: [
                  { label: 'Content', fields: { title: f.text({ required: true }) } },
                  { label: 'SEO', fields: { slug: f.slug({ from: 'title' }) } },
                ],
              }),
            },
          }),
        ]),
      ).toEqual([])
    })

    it('rejects duplicate layout container keys in different tabs of the same scope', () => {
      expect(
        issuesOf([
          notes({
            fields: {
              mainTabs: f.tabs({
                tabs: [
                  { label: 'Tab 1', fields: { sharedRow: f.row({ fields: { a: f.text() } }) } },
                  { label: 'Tab 2', fields: { sharedRow: f.row({ fields: { b: f.text() } }) } },
                ],
              }),
            },
          }),
        ]),
      ).toEqual([
        'collections.notes.fields.mainTabs.tabs["Tab 2"].fields.sharedRow: duplicate layout field key "sharedRow" in the same scope (declared in field "mainTabs" -> tab "Tab 1" -> field "sharedRow" and field "mainTabs" -> tab "Tab 2" -> field "sharedRow").',
      ])
    })
  })

  describe('join fields (ADR 0033)', () => {
    it('accepts valid join fields targeting single, hasMany, polymorphic, and group-nested relationships', () => {
      const authors: CollectionConfig = {
        slug: 'authors',
        fields: {
          name: f.text({ required: true }),
          posts: f.join({ collection: 'posts', on: 'author', limit: 10, sort: '-createdAt' }),
          activities: f.join({
            collection: 'activities',
            on: 'owner',
            where: { title: { equals: 'ok' } },
          }),
          profileTab: f.tabs({
            tabs: [
              {
                label: 'Links',
                fields: {
                  groupedPosts: f.join({ collection: 'posts', on: 'meta.reviewer' }),
                },
              },
            ],
          }),
        },
      }
      const posts: CollectionConfig = {
        slug: 'posts',
        fields: {
          title: f.text({ required: true }),
          author: f.relationship({ relationTo: 'authors' }),
          meta: f.group({
            fields: {
              reviewer: f.relationship({ relationTo: 'authors', hasMany: true }),
            },
          }),
        },
      }
      const activities: CollectionConfig = {
        slug: 'activities',
        fields: {
          title: f.text(),
          owner: f.relationship({ relationTo: ['authors', 'posts'] }),
        },
      }
      expect(issuesOf([authors, posts, activities])).toEqual([])
    })

    it('rejects join fields with missing targets, non-relationship on, wrong relationTo, or invalid options', () => {
      const authors: CollectionConfig = {
        slug: 'authors',
        fields: {
          name: f.text({ required: true }),
          missingCol: f.join({ collection: 'unknown', on: 'author' }),
          missingField: f.join({ collection: 'posts', on: 'nope' }),
          nonRelField: f.join({ collection: 'posts', on: 'title' }),
          wrongTarget: f.join({ collection: 'posts', on: 'category' }),
          badLimit: { type: 'join', collection: 'posts', on: 'author', limit: 101 },
          badSort: f.join({ collection: 'posts', on: 'author', sort: 'missingSort' }),
          badWhere: f.join({ collection: 'posts', on: 'author', where: { badKey: { equals: 1 } } }),
          locJoin: {
            type: 'join',
            collection: 'posts',
            on: 'author',
            localized: true,
          } as unknown as CollectionConfig['fields'][string],
          writeAccessJoin: {
            type: 'join',
            collection: 'posts',
            on: 'author',
            access: { read: () => true, update: () => false },
          } as unknown as CollectionConfig['fields'][string],
        },
      }
      const posts: CollectionConfig = {
        slug: 'posts',
        fields: {
          title: f.text(),
          author: f.relationship({ relationTo: 'authors' }),
          category: f.relationship({ relationTo: 'categories' }),
        },
      }
      const categories: CollectionConfig = {
        slug: 'categories',
        fields: { name: f.text() },
      }

      let issues: readonly string[] = []
      try {
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          localization: { locales: ['en', 'id'], defaultLocale: 'en' },
          collections: [authors, posts, categories],
        })
      } catch (err) {
        if (err instanceof LontarConfigError) issues = err.issues
      }
      expect(issues).toContain(
        'collections.authors.fields.missingCol: join field "missingCol" refers to unknown collection "unknown".',
      )
      expect(issues).toContain(
        'collections.authors.fields.missingField: join field "missingField" refers to unknown field "nope" on collection "posts".',
      )
      expect(issues).toContain(
        'collections.authors.fields.nonRelField: join field "nonRelField" field "title" on collection "posts" must be a relationship field, got "text".',
      )
      expect(issues).toContain(
        'collections.authors.fields.wrongTarget: join field "wrongTarget" field "category" on collection "posts" does not relate to "authors".',
      )
      expect(issues).toContain(
        'collections.authors.fields.badLimit.limit: join field "badLimit" limit must be a positive integer up to 100.',
      )
      expect(issues).toContain(
        'collections.authors.fields.badSort.sort: join field "badSort" has invalid sort "missingSort": Unknown field "missingSort"',
      )
      expect(issues).toContain(
        'collections.authors.fields.badWhere.where: join field "badWhere" has invalid where: Unknown field "badKey"',
      )
      expect(issues).toContain(
        'collections.authors.fields.locJoin: join field "locJoin" cannot be localized because it holds no stored data.',
      )
      expect(issues).toContain(
        'collections.authors.fields.writeAccessJoin.access: join field "writeAccessJoin" access does not support "update". Only "read" is supported.',
      )
    })

    it('rejects join fields inside group/array/blocks and on globals', () => {
      const posts: CollectionConfig = {
        slug: 'posts',
        fields: {
          author: f.relationship({ relationTo: 'authors' }),
        },
      }
      const authors: CollectionConfig = {
        slug: 'authors',
        fields: {
          meta: f.group({
            fields: {
              posts: f.join({ collection: 'posts', on: 'author' }),
            },
          }),
        },
      }
      expect(() =>
        defineConfig({
          secret: SECRET,
          db: fakeAdapter,
          collections: [authors, posts],
          globals: [
            {
              slug: 'site',
              fields: {
                posts: f.join({ collection: 'posts', on: 'author' }),
              },
            },
          ],
        }),
      ).toThrow(/cannot be nested inside group, array, or blocks.*only supported on collections/s)
    })
  })
})
