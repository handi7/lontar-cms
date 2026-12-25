import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { defineConfig, fields, type DatabaseAdapter } from '@lontar/core'
import { createRouteHandlers } from './index'

const post = { id: 1, title: 'Hello', createdAt: '2026-01-01', updatedAt: '2026-01-01' }
const db = {
  name: 'mock',
  find: vi.fn().mockResolvedValue({
    docs: [post],
    totalDocs: 1,
    limit: 10,
    page: 1,
    totalPages: 1,
  }),
  create: vi.fn(({ data }: { data: object }) => Promise.resolve({ ...post, ...data, id: 2 })),
} as unknown as DatabaseAdapter

const config = defineConfig({
  secret: 'test-secret-at-least-32-chars-long!',
  db,
  collections: [
    {
      slug: 'posts',
      access: { read: () => true, create: () => true },
      fields: { title: fields.text({ required: true }) },
    },
  ],
})

describe('createRouteHandlers', () => {
  it('answers a GET from the loader', async () => {
    const { loader } = createRouteHandlers(config)
    const response = await loader({ request: new Request('http://localhost:3000/api/posts') })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ docs: [{ title: 'Hello' }] })
  })

  it('answers a POST from the action', async () => {
    const { action } = createRouteHandlers(config)
    const request = new Request('http://localhost:3000/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'New' }),
    })
    const response = await action({ request })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ id: 2, title: 'New' })
  })

  it('passes on the options of createLontar', async () => {
    const { loader } = createRouteHandlers(config, { basePath: '/cms' })
    const get = (path: string) => loader({ request: new Request(`http://localhost:3000${path}`) })
    expect((await get('/cms/posts')).status).toBe(200)
    expect((await get('/api/posts')).status).toBe(404)
  })

  it('fits the loader and action of React Router', () => {
    const { loader, action } = createRouteHandlers(config)
    expectTypeOf(loader).toBeCallableWith({} as LoaderFunctionArgs)
    expectTypeOf(action).toBeCallableWith({} as ActionFunctionArgs)
  })
})
