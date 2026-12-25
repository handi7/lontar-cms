import type * as core from '@lontar/core'
import type { FieldFilter as CoreFieldFilter } from '@lontar/core/client'
import { describe, expectTypeOf, it } from 'vitest'
import type {
  Config,
  Post,
  PostAllLocales,
  SiteSettingsAllLocales,
} from './__fixtures__/lontar-types'
import { createClient } from './index'
import type { ClientTypes, FieldFilter, FilterValue, PaginatedDocs } from './index'

// Checked by `tsc`. Nothing here runs a request.
const client = createClient<Config>({ url: '/api' })
const untyped = createClient({ url: '/api' })

describe('types', () => {
  it('accepts the generated Config', () => {
    expectTypeOf<Config>().toExtend<ClientTypes>()
  })

  it('returns the generated types', () => {
    const _calls = () => ({
      page: client.find('blog-posts', { where: { title: 'x' }, locale: 'id' }),
      doc: client.findByID('blog-posts', 1),
      created: client.create('blog-posts', { title: 'x' }, { draft: true }),
      all: client.findByID('blog-posts', 1, { locale: 'all' }),
      allPages: client.find('blog-posts', { locale: 'all', depth: 1 }),
      allGlobal: client.findGlobal('site-settings', { locale: 'all' }),
    })
    type Results = ReturnType<typeof _calls>
    type Calls = { [K in keyof Results]: Awaited<Results[K]> }
    expectTypeOf<Calls['page']>().toEqualTypeOf<PaginatedDocs<Post>>()
    expectTypeOf<Calls['doc']>().toEqualTypeOf<Post | null>()
    expectTypeOf<Calls['created']>().toEqualTypeOf<Post>()
    expectTypeOf<Calls['all']>().toEqualTypeOf<PostAllLocales | null>()
    expectTypeOf<Calls['allPages']>().toEqualTypeOf<PaginatedDocs<PostAllLocales>>()
    expectTypeOf<Calls['allGlobal']>().toEqualTypeOf<SiteSettingsAllLocales>()
  })

  it('rejects what the config does not have', () => {
    const calls = () => [
      // @ts-expect-error -- unknown collection
      client.find('nope'),
      // @ts-expect-error -- unknown global
      client.findGlobal('nope'),
      // @ts-expect-error -- unknown field
      client.create('blog-posts', { nope: 1 }),
      // @ts-expect-error -- wrong type
      client.update('blog-posts', 1, { views: 'many' }),
      // @ts-expect-error -- join fields cannot be written
      client.create('authors', { name: 'Ann', posts: { docs: [], totalDocs: 0 } }),
      // @ts-expect-error -- unknown locale
      client.find('blog-posts', { locale: 'fr' }),
      // @ts-expect-error -- unknown operator
      client.find('blog-posts', { where: { title: { like: 'x' } } }),
      // @ts-expect-error -- one value where every locale is expected
      client.update('blog-posts', 1, { title: 'x' }, { locale: 'all' }),
    ]
    expectTypeOf(calls).toBeFunction()
  })

  it('accepts any slug without a Config', () => {
    const _find = () => untyped.find('anything', { locale: 'fr' })
    expectTypeOf<Awaited<ReturnType<typeof _find>>>().toEqualTypeOf<
      PaginatedDocs<Record<string, unknown>>
    >()
  })

  it('has the same shapes as @lontar/core', () => {
    expectTypeOf<PaginatedDocs<Post>>().toEqualTypeOf<core.PaginatedDocs<Post>>()
    expectTypeOf<FilterValue>().toEqualTypeOf<
      Exclude<CoreFieldFilter['equals'], undefined | unknown[]>
    >()
    expectTypeOf<keyof FieldFilter>().toEqualTypeOf<core.FilterOperator>()
  })
})
