import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { CLIENT_CONFIG_VERSION, type ClientConfig, type ClientJoinField } from '@lontar/core/client'
import { AdminContext } from '../context/AdminContext'
import { DocumentRefProvider } from '../context/DocumentRefContext'
import { PermissionsContext, type PermissionsContextValue } from '../context/PermissionsContext'
import { JoinFieldPanel } from './JoinFieldPanel'

const config: ClientConfig = {
  version: CLIENT_CONFIG_VERSION,
  collections: [
    {
      slug: 'posts',
      labels: { singular: 'Post', plural: 'Posts' },
      admin: { useAsTitle: 'headline', defaultColumns: ['headline'] },
      fields: [
        { name: 'headline', label: 'Headline', type: 'text', required: true },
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

const field: ClientJoinField = {
  name: 'posts',
  label: 'Written posts',
  type: 'join',
  required: false,
  collection: 'posts',
  on: 'author',
  limit: 2,
  sort: '-id',
  where: { archivedAt: null },
}

const ALL_POSTS = [
  { id: 13, headline: 'Third' },
  { id: 12, headline: 'Second' },
  { id: 11, headline: 'First' },
]

function stubFetch(docs: Array<Record<string, unknown>>, status = 200) {
  const urls: URL[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((raw: string) => {
      const url = new URL(raw, 'http://localhost')
      urls.push(url)
      const page = Number(url.searchParams.get('page'))
      const limit = Number(url.searchParams.get('limit'))
      const totalPages = Math.max(1, Math.ceil(docs.length / limit))
      const body =
        status === 200
          ? {
              docs: docs.slice((page - 1) * limit, page * limit),
              totalDocs: docs.length,
              limit,
              page,
              totalPages,
              hasNextPage: page < totalPages,
              hasPrevPage: page > 1,
            }
          : { error: 'Validation failed' }
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    }),
  )
  return urls
}

function panel(id: string | undefined, draft: boolean, canRead: boolean, client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <AdminContext.Provider value={{ config, apiBase: '/api', basePath: '/admin' }}>
        <PermissionsContext.Provider
          value={{ canReadCollection: () => canRead } as unknown as PermissionsContextValue}
        >
          <DocumentRefProvider collection="authors" id={id} draft={draft}>
            <JoinFieldPanel field={field} />
          </DocumentRefProvider>
        </PermissionsContext.Provider>
      </AdminContext.Provider>
    </QueryClientProvider>
  )
}

function renderPanel({ id = '7', draft = false, canRead = true } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(panel(id, draft, canRead, client))
  return { moveTo: (next: string) => view.rerender(panel(next, draft, canRead, client)) }
}

describe('JoinFieldPanel (#514)', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('lists related documents with links and the total count', async () => {
    const urls = stubFetch(ALL_POSTS)
    renderPanel()

    const link = await screen.findByRole('link', { name: 'Third' })
    expect(link.getAttribute('href')).toBe('/admin/posts/13')
    expect(screen.getByRole('link', { name: 'Second' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Written posts' }).textContent).toContain('3')

    const params = urls[0]!.searchParams
    expect(urls[0]!.pathname).toBe('/api/posts')
    expect(params.get('limit')).toBe('2')
    expect(params.get('sort')).toBe('-id')
    expect(params.get('draft')).toBeNull()
    // `archivedAt: null` has to survive the query string, or archived posts would be listed.
    expect(JSON.parse(params.get('where')!)).toEqual({
      and: [{ author: { equals: 7 } }, { archivedAt: null }],
    })
  })

  it('asks for drafts when the form edits drafts', async () => {
    const urls = stubFetch(ALL_POSTS)
    renderPanel({ draft: true })
    await screen.findByRole('link', { name: 'Third' })
    expect(urls[0]!.searchParams.get('draft')).toBe('true')
  })

  it('pages through the results and starts over on another document', async () => {
    const urls = stubFetch(ALL_POSTS)
    const { moveTo } = renderPanel()
    await screen.findByRole('link', { name: 'Third' })

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByRole('link', { name: 'First' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Third' })).toBeNull()

    moveTo('8')
    await waitFor(() => expect(urls).toHaveLength(3))
    expect(urls[2]!.searchParams.get('page')).toBe('1')
    expect(urls[2]!.searchParams.get('where')).toContain('"equals":8')
  })

  it('shows an empty state without page controls', async () => {
    stubFetch([])
    renderPanel()
    expect(await screen.findByText('No related documents')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  })

  it('shows an error instead of a list when the request is rejected', async () => {
    stubFetch([], 400)
    renderPanel()
    expect(await screen.findByText('Failed to load related documents')).toBeTruthy()
    expect(screen.queryByText('No related documents')).toBeNull()
  })

  it('requests nothing while the document is being created', () => {
    const urls = stubFetch(ALL_POSTS)
    const client = new QueryClient()
    render(panel(undefined, false, true, client))
    expect(screen.getByText('Save this document to see related documents')).toBeTruthy()
    expect(urls).toHaveLength(0)
  })

  it('is hidden when the user cannot read the target collection', () => {
    const urls = stubFetch(ALL_POSTS)
    renderPanel({ canRead: false })
    expect(screen.queryByTestId('join-posts')).toBeNull()
    expect(urls).toHaveLength(0)
  })
})
