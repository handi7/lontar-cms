import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { CLIENT_CONFIG_VERSION, type ClientConfig } from '@lontar/core/client'
import { Admin } from '../Admin'

function makeConfig(autosave: boolean): ClientConfig {
  return {
    version: CLIENT_CONFIG_VERSION,
    collections: [
      {
        slug: 'authors',
        labels: { singular: 'Author', plural: 'Authors' },
        ...(autosave && { versions: { drafts: true, autosave: { interval: 500 } } }),
        admin: { useAsTitle: 'name', defaultColumns: ['name'] },
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          {
            name: 'sections',
            label: 'Sections',
            type: 'tabs',
            required: false,
            tabs: [
              {
                label: 'Posts',
                fields: [
                  {
                    name: 'posts',
                    label: 'Posts',
                    type: 'join',
                    required: false,
                    collection: 'posts',
                    on: 'author',
                    limit: 10,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        slug: 'posts',
        labels: { singular: 'Post', plural: 'Posts' },
        admin: { useAsTitle: 'title', defaultColumns: ['title'] },
        fields: [
          { name: 'title', label: 'Title', type: 'text', required: true },
          {
            name: 'author',
            label: 'Author',
            type: 'relationship',
            relationTo: 'authors',
            required: false,
          },
        ],
      },
    ],
    globals: [],
  }
}

const author = {
  id: 1,
  name: 'Ada',
  posts: { docs: [], totalDocs: 1 },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

function stubApi(config: ClientConfig) {
  const patches: { url: string; body: Record<string, unknown> }[] = []
  const json = (data: unknown) =>
    Promise.resolve(
      new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }),
    )
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/_lontar/config')) return json(config)
      if (url.includes('/auth/get-session')) {
        return json({
          user: { id: 'u1', name: 'Admin', email: 'admin@example.com' },
          session: {
            id: 's1',
            userId: 'u1',
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          },
        })
      }
      if (url.includes('/api/authors/1') && init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>
        patches.push({ url, body })
        return json({ ...author, ...body, updatedAt: '2026-01-02T00:00:00.000Z' })
      }
      if (url.includes('/api/authors/1')) return json(author)
      if (url.includes('/api/posts')) {
        return json({
          docs: [{ id: 5, title: 'Notes on the Engine' }],
          totalDocs: 1,
          limit: 10,
          page: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPrevPage: false,
        })
      }
      return Promise.reject(new Error(`Unhandled URL: ${url}`))
    }),
  )
  return patches
}

async function openAuthor(config: ClientConfig) {
  const patches = stubApi(config)
  const history = createMemoryHistory({ initialEntries: ['/admin/authors/1'] })
  render(<Admin apiBase="/api" basePath="/admin" history={history} />)
  const name = await screen.findByRole('textbox', { name: /Name/i })
  await waitFor(() => expect((name as HTMLInputElement).value).toBe('Ada'))
  fireEvent.change(name, { target: { value: 'Ada Lovelace' } })
  return patches
}

describe('Edit form with a join field (#514)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    cleanup()
  })

  it('shows the panel and saves without sending the join', async () => {
    const patches = await openAuthor(makeConfig(false))
    expect(await screen.findByRole('link', { name: 'Notes on the Engine' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]!.body).toEqual({ name: 'Ada Lovelace' })
  })

  it('autosaves without sending the join', async () => {
    const patches = await openAuthor(makeConfig(true))
    act(() => {
      vi.advanceTimersByTime(600)
    })
    await waitFor(() => expect(patches.length).toBeGreaterThanOrEqual(1))
    expect(patches[0]!.url).toContain('autosave=true')
    expect(patches[0]!.body).toEqual({ name: 'Ada Lovelace' })
  })
})
