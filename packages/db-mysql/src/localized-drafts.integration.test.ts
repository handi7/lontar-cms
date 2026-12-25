import { describe, it } from 'vitest'
import { registerLocalizedDraftsConformanceSuite } from '@lontar/db-test-suite'
import { mysqlAdapter } from './adapter'
import { isMySqlAvailable, setupTestDatabase } from './test-database'

const mysqlAvailable = await isMySqlAvailable()

if (!mysqlAvailable) {
  if (process.env.CI) {
    throw new Error('MySQL is not reachable in CI. Integration tests cannot run.')
  }
  describe.skip('mysqlAdapter: drafts of localized groups (integration)', () => {
    it('skipped because the MySQL server is not reachable', () => {})
  })
} else {
  registerLocalizedDraftsConformanceSuite({
    name: 'mysqlAdapter',
    label: 'MySQL adapter',
    dialect: 'mysql',
    createAdapter: (url) => mysqlAdapter({ url }),
    setupTestDatabase,
  })
}
