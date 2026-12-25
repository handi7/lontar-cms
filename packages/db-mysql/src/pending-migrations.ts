import fs from 'node:fs'
import path from 'node:path'
import type { Pool, RowDataPacket } from 'mysql2/promise'

interface MigrationJournal {
  entries?: { tag: string; when: number }[]
}

/**
 * The migrations Drizzle's migrator would run: the ones in the journal that are newer than the
 * last one it recorded.
 */
export function listPendingMigrations(migrationsDir: string, last: number | null): string[] {
  const journalPath = path.join(migrationsDir, 'meta', '_journal.json')
  if (!fs.existsSync(journalPath)) return []
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf-8')) as MigrationJournal
  return (journal.entries ?? [])
    .filter((entry) => last === null || entry.when > last)
    .map((entry) => entry.tag)
}

/** When the last migration that was run was created, or null when none was. */
export async function findLastMigration(pool: Pool): Promise<number | null> {
  const [tables] = await pool.query<RowDataPacket[]>(
    "SHOW TABLES LIKE '\\_\\_drizzle\\_migrations'",
  )
  if (tables.length === 0) return null
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT MAX(`created_at`) AS `last` FROM `__drizzle_migrations`',
  )
  const last: unknown = rows[0]?.last
  return last === null || last === undefined ? null : Number(last)
}
