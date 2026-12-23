import { describe, expect, it } from 'vitest'
import type { ClientCollection, ClientJoinField } from '@lontar/core/client'
import { buildJoinWhere } from './join-query'

const posts = {
  slug: 'posts',
  labels: { singular: 'Post', plural: 'Posts' },
  admin: { useAsTitle: 'title', defaultColumns: [] },
  fields: [
    { name: 'author', type: 'relationship', relationTo: 'authors' },
    { name: 'coAuthors', type: 'relationship', relationTo: 'authors', hasMany: true },
    {
      name: 'layout',
      type: 'row',
      fields: [{ name: 'owner', type: 'relationship', relationTo: ['authors', 'teams'] }],
    },
    {
      name: 'meta',
      type: 'group',
      fields: [
        {
          name: 'reviewers',
          type: 'relationship',
          relationTo: ['authors', 'teams'],
          hasMany: true,
        },
      ],
    },
  ],
} as unknown as ClientCollection

function joinOn(on: string, where?: ClientJoinField['where']): ClientJoinField {
  return {
    name: 'posts',
    label: 'Posts',
    type: 'join',
    required: false,
    collection: 'posts',
    on,
    limit: 10,
    where,
  }
}

const source = { collection: 'authors', id: '7' }

describe('buildJoinWhere (#514)', () => {
  it('links through a single-target relationship by id', () => {
    expect(buildJoinWhere(joinOn('author'), posts, source)).toEqual({ author: { equals: 7 } })
    expect(buildJoinWhere(joinOn('coAuthors'), posts, source)).toEqual({ coAuthors: { equals: 7 } })
  })

  it('links through a polymorphic relationship with one combined object', () => {
    expect(buildJoinWhere(joinOn('owner'), posts, source)).toEqual({
      owner: { relationTo: 'authors', value: 7 },
    })
    expect(buildJoinWhere(joinOn('meta.reviewers'), posts, source)).toEqual({
      'meta.reviewers': { relationTo: 'authors', value: 7 },
    })
  })

  it("keeps the join's own where alongside the link, even when both use the same field", () => {
    const where = { author: { not_equals: null }, archivedAt: null }
    expect(buildJoinWhere(joinOn('author', where), posts, source)).toEqual({
      and: [{ author: { equals: 7 } }, where],
    })
  })
})
