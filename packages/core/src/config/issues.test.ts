import { describe, expect, it } from 'vitest'
import { fakeAdapter, SECRET } from '../__fixtures__/posts'
import { block, fields as f } from '../fields'
import type { Field } from '../fields/types'
import { defineConfig, LontarConfigError } from './define-config'
import { at, atItem, formatIssue, under } from './issues'
import type { Config } from './types'

function errorOf(config: Record<string, unknown>): LontarConfigError {
  try {
    defineConfig({ secret: SECRET, db: fakeAdapter, collections: [], ...config })
  } catch (error) {
    if (error instanceof LontarConfigError) return error
    throw error
  }
  throw new Error('Expected the config to be rejected')
}

const pathsOf = (config: Record<string, unknown>) => errorOf(config).details.map((d) => d.path)
const posts = (fields: Record<string, unknown>) => ({ collections: [{ slug: 'posts', fields }] })
const broken = f.text({ maxLength: -1 })

describe('config paths', () => {
  it('joins keys, and puts a key with spaces or dots in brackets', () => {
    expect(at('', 'auth')).toBe('auth')
    expect(at('collections', 'blog-posts')).toBe('collections.blog-posts')
    expect(at('tabs', 'Main content')).toBe('tabs["Main content"]')
    expect(at('webhooks', 0)).toBe('webhooks[0]')
    expect(atItem('views', undefined, 2)).toBe('views[2]')
    expect(under('', 'webhooks[0].url')).toBe('webhooks[0].url')
    expect(formatIssue({ path: '', message: 'broken' })).toBe('broken')
  })

  it('gives the path and message apart in details, and together in issues', () => {
    const error = errorOf(posts({ title: broken }))
    expect(error.details).toEqual([
      {
        path: 'collections.posts.fields.title.maxLength',
        message: 'text field "title" maxLength must be a positive integer.',
      },
    ])
    expect(error.issues).toEqual([
      'collections.posts.fields.title.maxLength: text field "title" maxLength must be a positive integer.',
    ])
    expect(error.message).toBe(`Invalid Lontar config:\n  - ${error.issues[0]}`)
  })

  it('still accepts plain strings', () => {
    expect(new LontarConfigError(['broken']).issues).toEqual(['broken'])
  })

  it.each([
    ['group', { seo: f.group({ fields: { title: broken } }) }, 'seo.fields.title'],
    ['array', { rows: f.array({ fields: { title: broken } }) }, 'rows.fields.title'],
    ['row', { line: f.row({ fields: { title: broken } }) }, 'line.fields.title'],
    [
      'collapsible',
      { more: f.collapsible({ label: 'More', fields: { title: broken } }) },
      'more.fields.title',
    ],
    [
      'tabs',
      { layout: f.tabs({ tabs: [{ label: 'Main content', fields: { title: broken } }] }) },
      'layout.tabs["Main content"].fields.title',
    ],
    [
      'blocks',
      { body: f.blocks({ blocks: [block({ slug: 'hero', fields: { title: broken } })] }) },
      'body.blocks.hero.fields.title',
    ],
  ])('names a field nested in %s', (_name, fields, path) => {
    expect(pathsOf(posts(fields))).toEqual([`collections.posts.fields.${path}.maxLength`])
  })

  it('names a relationship inside a layout field inside a group', () => {
    const author = f.relationship({ relationTo: 'authors' })
    const fields = { meta: f.group({ fields: { line: f.row({ fields: { author } }) } }) }
    expect(pathsOf(posts(fields))).toEqual([
      'collections.posts.fields.meta.fields.line.fields.author',
    ])
  })

  it('names options outside collections', () => {
    expect(
      pathsOf({
        auth: { defaultRole: 'nobody' },
        pagination: { maxLimit: 0 },
        localization: { locales: ['en'], defaultLocale: 'id' },
        webhooks: [{ url: 'nope', events: ['change'] }],
        endpoints: [{ name: 'stats', method: 'get', path: 'stats', handler: () => null }],
        admin: { views: [{ key: 'seo', label: 'SEO', component: '' }] },
      }),
    ).toEqual([
      'auth.defaultRole',
      'pagination.maxLimit',
      'localization.defaultLocale',
      'webhooks[0].url',
      'endpoints.stats.path',
      'admin.views.seo.component',
    ])
  })
})

describe('config shape', () => {
  it.each([
    ['no collections', { collections: undefined }, 'collections'],
    ['an undefined collection', { collections: [undefined] }, 'collections[0]'],
    ['a collection without a slug', { collections: [{ fields: {} }] }, 'collections[0].slug'],
    ['a collection without fields', { collections: [{ slug: 'a' }] }, 'collections.a.fields'],
    ['globals that are not a list', { globals: {} }, 'globals'],
    ['a global without fields', { globals: [{ slug: 'site' }] }, 'globals.site.fields'],
    ['an undefined field', posts({ title: undefined }), 'collections.posts.fields.title'],
    ['a function that was not called', posts({ title: f.text }), 'collections.posts.fields.title'],
    ['an unknown type', posts({ title: { type: 'string' } }), 'collections.posts.fields.title'],
    [
      'a group without fields',
      posts({ seo: { type: 'group' } }),
      'collections.posts.fields.seo.fields',
    ],
    [
      'a broken field in a block',
      posts({ body: { type: 'blocks', blocks: [{ slug: 'hero', fields: { title: 1 } }] } }),
      'collections.posts.fields.body.blocks.hero.fields.title',
    ],
  ])('reports %s', (_name, config, path) => {
    expect(pathsOf(config)).toEqual([path])
  })

  it('reports shape problems together with the options that do not depend on them', () => {
    expect(pathsOf({ secret: '', collections: [undefined] })).toEqual(['secret', 'collections[0]'])
  })

  it('accepts every field type', () => {
    const target = { slug: 'media', upload: true, fields: {} }
    const all: Record<string, Field> = {
      number: f.number(),
      code: f.code(),
      json: f.json(),
      point: f.point(),
      radio: f.radio({ options: ['a'] }),
      richText: f.richText(),
      image: f.upload({ relationTo: 'media' }),
    }
    const config = { collections: [target, { slug: 'posts', fields: all }], storage: {} }
    expect(() =>
      defineConfig({ secret: SECRET, db: fakeAdapter, ...config } as unknown as Config),
    ).not.toThrow()
  })
})
