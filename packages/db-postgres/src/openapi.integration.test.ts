import { describe, it } from 'vitest'
import { registerOpenApiConformanceSuite } from '@lontar/db-test-suite'
import { postgresAdapter } from './adapter'
import { isPostgresAvailable, setupTestDatabase } from './test-database'

const postgresAvailable = await isPostgresAvailable()

if (!postgresAvailable) {
  if (process.env.CI) {
    throw new Error('PostgreSQL is not reachable in CI. Integration tests cannot run.')
  }
  describe.skip('postgresAdapter: OpenAPI document (integration)', () => {
    it('skipped because PostgreSQL server is not reachable', () => {})
  })
} else {
  registerOpenApiConformanceSuite({
    name: 'postgresAdapter',
    label: 'Postgres adapter',
    dialect: 'postgresql',
    createAdapter: (url) => postgresAdapter({ url }),
    setupTestDatabase,
  })
}
