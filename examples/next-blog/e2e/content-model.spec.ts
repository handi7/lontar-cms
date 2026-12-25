import { test, expect, type Page } from '@playwright/test'
import { openTab } from './helpers'

interface SavedPost {
  id: number
  slug: string
  tags: string[]
  postLayout: string
  embedCode: string
  structuredData: unknown
}

test.describe('Content model: M13 fields (#516)', () => {
  const adminEmail = 'admin@example.com'
  const adminPassword = 'password123'

  test.beforeAll(async ({ request }) => {
    const checkRes = await request.get('/api/_lontar/first-user')
    if (checkRes.ok()) {
      const { canRegisterFirstUser } = (await checkRes.json()) as { canRegisterFirstUser: boolean }
      if (canRegisterFirstUser) {
        await request.post('/api/_lontar/first-user', {
          data: { name: 'Admin User', email: adminEmail, password: adminPassword },
        })
      }
    }
  })

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin')
    await page.locator('input[type="email"]').fill(adminEmail)
    await page.locator('input[type="password"]').fill(adminPassword)
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page.getByRole('link', { name: 'Posts', exact: true })).toBeVisible({
      timeout: 15000,
    })
  })

  /** Creates a document over REST with the signed-in session, published unless `draft` is set. */
  async function createDoc(
    page: Page,
    collection: string,
    data: Record<string, unknown>,
    { draft = false } = {},
  ): Promise<void> {
    const res = await page.request.post(`/api/${collection}?draft=${draft}`, { data })
    expect(res.ok(), await res.text()).toBe(true)
  }

  async function findPost(page: Page, title: string): Promise<SavedPost> {
    const res = await page.request.get('/api/posts', {
      params: { where: JSON.stringify({ title: { equals: title } }) },
    })
    expect(res.ok(), await res.text()).toBe(true)
    const { docs } = (await res.json()) as { docs: SavedPost[] }
    expect(docs).toHaveLength(1)
    return docs[0]
  }

  test('creates and edits a post with tags, layout, embed code and JSON', async ({ page }) => {
    const title = `Content Model ${Date.now()}`
    await page.goto('/admin/posts/create')
    await page.locator('input[name="title"]').fill(title)

    const tagInput = page.getByPlaceholder('Add Tags...')
    await tagInput.fill('typescript')
    await tagInput.press('Enter')
    await tagInput.fill('cms')
    await tagInput.press('Enter')
    await expect(page.getByTestId('tags-tags')).toContainText('typescript')

    await openTab(page, 'Settings')
    await page.getByTestId('radio-postLayout-wide').click()
    const advanced = page.getByRole('button', { name: /Advanced options/ })
    await expect(advanced).toHaveAttribute('aria-expanded', 'false')
    await advanced.click()
    await page.locator('textarea#embedCode').fill('<p id="demo">Embedded demo</p>')
    await page
      .locator('textarea#structuredData')
      .fill('{"@type":"BlogPosting","headline":"</script>"}')

    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Posts', exact: true })).toBeVisible()

    const saved = await findPost(page, title)
    expect(saved).toMatchObject({
      tags: ['typescript', 'cms'],
      postLayout: 'wide',
      embedCode: '<p id="demo">Embedded demo</p>',
      structuredData: { '@type': 'BlogPosting', headline: '</script>' },
    })

    // The public page renders each field, with the embed in a sandboxed frame.
    await page.goto(`/posts/${saved.slug}`)
    await expect(page.locator('article[data-layout="wide"]')).toBeVisible()
    await expect(page.getByTestId('post-tags')).toHaveText('#typescript#cms')
    await expect(page.getByTestId('post-embed')).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(page.frameLocator('[data-testid="post-embed"]').locator('#demo')).toHaveText(
      'Embedded demo',
    )
    const jsonLd = await page.locator('script[type="application/ld+json"]').textContent()
    expect(JSON.parse(jsonLd ?? '')).toEqual({ '@type': 'BlogPosting', headline: '</script>' })

    // Edit: the saved values are loaded back, and each can be changed.
    await page.goto(`/admin/posts/${saved.id}`)
    await expect(page.getByTestId('tags-tags')).toContainText('typescript')
    await page.getByRole('button', { name: 'Remove typescript' }).click()
    await openTab(page, 'Settings')
    await expect(page.getByTestId('radio-postLayout-wide')).toBeChecked()
    await page.getByTestId('radio-postLayout-minimal').click()
    await page.getByRole('button', { name: /Advanced options/ }).click()
    await expect(page.locator('textarea#embedCode')).toHaveValue('<p id="demo">Embedded demo</p>')
    await page.locator('textarea#structuredData').fill('["a", 1]')
    await page.getByRole('button', { name: 'Publish', exact: true }).click()

    await expect
      .poll(async () => {
        const { tags, postLayout, structuredData } = await findPost(page, title)
        return { tags, postLayout, structuredData }
      })
      .toEqual({ tags: ['cms'], postLayout: 'minimal', structuredData: ['a', 1] })
  })

  test('shows an error from a hidden tab and from the collapsed section', async ({ page }) => {
    await page.goto('/admin/posts/create')
    const contentTab = page.getByRole('tab', { name: /^Content/ })
    const settingsTab = page.getByRole('tab', { name: /^Settings/ })

    // The missing title is on the Content tab, which is hidden when the form is submitted.
    await openTab(page, 'Settings')
    await expect(page.locator('input[name="title"]')).not.toBeVisible()
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(contentTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('tab-error-badge-postTabs-tab-0')).toHaveText('1')
    await expect(page.locator('input[name="title"]')).toBeVisible()

    // Invalid JSON is inside the collapsed section of the Settings tab.
    await openTab(page, 'Settings')
    const advanced = page.getByRole('button', { name: /Advanced options/ })
    await advanced.click()
    await page.locator('textarea#structuredData').fill('{not json')
    await advanced.click()
    await expect(advanced).toHaveAttribute('aria-expanded', 'false')
    await openTab(page, 'Content')
    await page.locator('input[name="title"]').fill(`Invalid JSON ${Date.now()}`)
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(settingsTab).toHaveAttribute('aria-selected', 'true')
    await expect(advanced).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('textarea#structuredData')).toBeVisible()
  })

  test('features a post, then a page, with the mixed-collection picker', async ({ page }) => {
    const id = Date.now()
    const postTitle = `Featured Post ${id}`
    const pageTitle = `Featured Page ${id}`
    await createDoc(page, 'posts', { title: postTitle })
    await createDoc(page, 'pages', { title: pageTitle })

    async function feature(collection: 'posts' | 'pages', label: string, title: string) {
      await page.goto('/admin/globals/site-settings')
      const picker = page
        .getByTestId('relationship-open-search')
        .or(page.getByTestId('relationship-change'))
      await picker.click()
      await page.getByTestId(`relationship-collection-${collection}`).click()
      await page.getByTestId('relationship-search').fill(title)
      await page.getByRole('button', { name: new RegExp(title) }).click()
      await expect(page.getByTestId('relationship-single-selected')).toContainText(title)
      await expect(page.getByTestId('relationship-collection-badge')).toHaveText(label)
      await page.getByRole('button', { name: 'Save Changes' }).click()
      await expect(page.getByText('Changes saved successfully.')).toBeVisible()
    }

    await feature('posts', 'Post', postTitle)
    await page.goto('/')
    await expect(page.getByTestId('featured-banner').getByRole('link')).toHaveText(postTitle)

    await feature('pages', 'Page', pageTitle)
    await page.goto('/')
    await page.getByTestId('featured-banner').getByRole('link', { name: pageTitle }).click()
    await expect(page.getByTestId('page-title')).toHaveText(pageTitle)
  })

  test('saves an author location and lists the posts that point at the author', async ({
    page,
  }) => {
    const id = Date.now()
    const authorName = `Joined Author ${id}`
    await page.goto('/admin/authors/create')
    await page.locator('input[name="name"]').fill(authorName)
    await page.getByTestId('point-input-location-lng').fill('106.8272')
    await page.getByTestId('point-input-location-lat').fill('-6.1754')
    await page.getByRole('button', { name: 'Create Author' }).click()
    await expect(page.getByRole('heading', { name: 'Authors', exact: true })).toBeVisible()
    await page.getByRole('link', { name: authorName }).click()
    await expect(page.getByTestId('point-input-location-lng')).toHaveValue('106.8272')
    await expect(page.getByTestId('join-posts')).toContainText('No related documents')
    const authorId = Number(new URL(page.url()).pathname.split('/').pop())

    await createDoc(page, 'posts', { title: `Published by ${id}`, author: authorId })
    await createDoc(page, 'posts', { title: `Draft by ${id}`, author: authorId }, { draft: true })

    // The panel on the author's edit form.
    await page.reload()
    const joinedPost = page
      .getByTestId('join-posts')
      .getByRole('link', { name: `Published by ${id}` })
    await expect(joinedPost).toBeVisible()

    // The public author page, reached from the post. Drafts are not listed.
    await page.goto('/')
    await page.getByRole('link', { name: `Published by ${id}` }).click()
    await expect(page.getByTestId('post-date')).toBeVisible()
    await page.getByTestId('post-author').getByRole('link', { name: authorName }).click()
    await expect(page.getByTestId('author-name')).toHaveText(authorName)
    await expect(page.getByTestId('author-location')).toHaveText('-6.1754, 106.8272')
    await expect(page.getByTestId('author-post-count')).toHaveText('1 article')
    await expect(page.getByTestId('author-posts')).toContainText(`Published by ${id}`)
    await expect(page.getByTestId('author-posts')).not.toContainText(`Draft by ${id}`)
  })
})
