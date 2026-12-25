import path from 'node:path'
import { expect, test } from '@playwright/test'

const image = path.join(import.meta.dirname, 'fixtures/test-image.png')
const user = { name: 'Admin User', email: 'admin@example.com', password: 'password123' }

// Goes through everything the adapter connects: the admin, sign-in, a file upload, and pages that
// read content through the Local API.
test('publishes a post with an image and shows it on the site', async ({ page, request }) => {
  // Has its own cookies, so the page still has to sign in. Answers 4xx after the first run.
  await request.post('/api/_lontar/first-user', { data: user })
  await page.goto('/admin')
  await page.locator('input[type="email"]').fill(user.email)
  await page.locator('input[type="password"]').fill(user.password)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.getByRole('link', { name: 'Posts', exact: true }).click()
  await page.getByRole('link', { name: 'Create Post' }).first().click()

  const title = `Hello ${Date.now()}`
  await page.locator('input[name="title"]').fill(title)
  await page.locator('textarea[name="body"]').fill('Written in the admin.')
  await page.getByTestId('upload-picker-quick-input').setInputFiles(image)
  await expect(page.getByTestId('upload-picker-selected')).toBeVisible()

  // A draft stays off the site.
  await page.getByRole('button', { name: 'Publishing options' }).click()
  await page.getByRole('menuitem', { name: 'Save Draft' }).click()
  await expect(page.getByRole('link', { name: title })).toBeVisible()
  const visitor = await page.context().browser()!.newPage()
  await visitor.goto('/')
  await expect(visitor.getByRole('link', { name: 'Admin', exact: true })).toBeVisible()
  await expect(visitor.getByRole('link', { name: title })).toHaveCount(0)

  await page.getByRole('link', { name: title }).click()
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(page.getByText('Published successfully!')).toBeVisible()

  await visitor.reload()
  await visitor.getByRole('link', { name: title }).click()
  await expect(visitor.getByRole('heading', { name: title })).toBeVisible()
  await expect(visitor.getByText('Written in the admin.')).toBeVisible()
  const cover = visitor.getByRole('img', { name: 'test-image.png' })
  await expect(cover).toBeVisible()
  await expect
    .poll(() => cover.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)

  expect((await visitor.goto('/posts/not-there'))?.status()).toBe(404)
  expect((await visitor.request.post('/api/posts', { data: { title: 'x' } })).status()).toBe(401)
})
