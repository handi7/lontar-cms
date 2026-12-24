import { describe, it } from 'vitest'
import { registerGlobalHasManyConformanceSuite } from '@lontar/db-test-suite'
import { mysqlAdapter } from './adapter'
import { isMySqlAvailable, setupTestDatabase } from './test-database'

const mysqlAvailable = await isMySqlAvailable()

if (!mysqlAvailable) {
  if (process.env.CI) {
    throw new Error('MySQL is not reachable in CI. Integration tests cannot run.')
  }
  describe.skip('mysqlAdapter: hasMany relationships on globals (integration)', () => {
    it('skipped because the MySQL server is not reachable', () => {})
  })
} else {
  registerGlobalHasManyConformanceSuite({
    name: 'mysqlAdapter',
    label: 'MySQL adapter',
    dialect: 'mysql',
    createAdapter: (url) => mysqlAdapter({ url }),
    setupTestDatabase,
  })
}
