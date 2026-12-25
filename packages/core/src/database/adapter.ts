export {
  DatabaseError,
  UniqueConstraintError,
  ForeignKeyConstraintError,
  NotNullConstraintError,
  CheckConstraintError,
  type ValidationErrorResponse,
  formatUniqueConstraintError,
  formatNotNullConstraintError,
  formatForeignKeyConstraintError,
  formatCheckConstraintError,
} from './errors'
import type { DocStatus, SystemFields } from '../client/system-fields'
import type { CollectionConfig, Config, GlobalConfig, LocalizationConfig } from '../config/types'
import type { SortItem, Where } from '../query/types'

/** Field values keyed by field name, as written by create and update. */
export type DocumentData = Record<string, unknown>

/** A document as read back from the database: system fields plus field values. */
export interface StoredDoc extends SystemFields {
  [field: string]: unknown
}

export interface StoredVersion {
  id: number
  parentId: number
  versionNumber: number
  snapshot: DocumentData
  _status: DocStatus
  autosave: boolean
  createdAt: string
  createdBy: string | null
}

export interface SaveVersionArgs {
  collection?: CollectionConfig
  global?: GlobalConfig
  parentId?: number
  snapshot: DocumentData
  status: DocStatus
  autosave?: boolean
  userId?: string | null
}

export interface FindVersionsArgs {
  collection?: CollectionConfig
  global?: GlobalConfig
  parentId?: number
  page?: number
  limit?: number
  sort?: string | SortItem[]
}

export interface PaginatedVersions<T = StoredVersion> {
  docs: T[]
  totalDocs: number
  limit: number
  page: number
  totalPages: number
}

export interface FindArgs {
  collection: CollectionConfig
  /** Page size. */
  limit: number
  /** 1-based. */
  page: number
  /** Sort string or parsed SortItem[] */
  sort?: string | SortItem[]
  /** Filter conditions */
  where?: Where
  /**
   * If true, ignores the collection's `pagination.maxLimit` ceiling.
   * Used for internal engine queries such as depth population batch fetching.
   */
  overrideLimit?: boolean
  /** Requested locale code, or 'all'. */
  locale?: string
  /** Explicit fallback locale code, or false to disable fallback. */
  fallbackLocale?: string | false
}

export interface PaginatedDocs<T = StoredDoc> {
  docs: T[]
  totalDocs: number
  limit: number
  page: number
  totalPages: number
}

export interface FindJoinedArgs {
  /** Target collection referenced by the join field. */
  collection: CollectionConfig
  /** Relationship field name on the target collection. */
  on: string
  /** Collection slug of the parent documents. */
  sourceCollection: string
  /** Parent document IDs to batch-load joined docs for. */
  parentIds: number[]
  /** Combined filter (join.where + access constraint + published filter). */
  where?: Where
  /** Sort string or SortItem[] from the join field. */
  sort?: string | SortItem[]
  /** Maximum joined documents per parent (default 10, max 100). */
  limit: number
  /** When false (depth=0), only totalDocs counts are loaded and docs is []. */
  includeDocs: boolean
  /** Requested locale code, or 'all'. */
  locale?: string
  /** Explicit fallback locale code, or false to disable fallback. */
  fallbackLocale?: string | false
}

export interface JoinFieldResult<TDoc = StoredDoc> {
  docs: TDoc[]
  totalDocs: number
}

/**
 * Everything core needs from a database. Core never imports Drizzle; each
 * database package implements this. See docs/adr/0002-drizzle-mysql-adapter.md
 * and docs/adr/0025-postgres-adapter.md.
 *
 * Runtime methods receive the collection config on every call, so an adapter
 * never holds a copy of the config that could go stale.
 */
export interface DatabaseAdapter {
  /** Human-readable adapter name, e.g. 'mysql' or 'postgres'. Used in error messages and logs. */
  readonly name: string
  /** Drizzle Kit dialect identifier: 'mysql' | 'postgresql' | 'sqlite'. */
  readonly dialect?: 'mysql' | 'postgresql' | 'sqlite'
  /** Optional maximum VARCHAR length supported by the database engine. */
  readonly maxStringLength?: number
  /** Underlying adapter for Better Auth (e.g. drizzleAdapter). */
  readonly authAdapter?: unknown
  /** Optional content localization settings. */
  localization?: LocalizationConfig

  // Runtime: called while serving requests.
  find(args: FindArgs): Promise<PaginatedDocs>
  findJoined?(args: FindJoinedArgs): Promise<Map<number, JoinFieldResult>>
  findByID(args: {
    collection: CollectionConfig
    id: number
    forUpdate?: boolean
    locale?: string
    fallbackLocale?: string | false
  }): Promise<StoredDoc | null>
  create(args: {
    collection: CollectionConfig
    data: DocumentData
    locale?: string
  }): Promise<StoredDoc>
  update(args: {
    collection: CollectionConfig
    id: number
    data: DocumentData
    locale?: string
  }): Promise<StoredDoc | null>
  delete(args: {
    collection: CollectionConfig
    id: number
    locale?: string
  }): Promise<StoredDoc | null>

  findGlobal(args: {
    global: GlobalConfig
    draft?: boolean
    forUpdate?: boolean
    locale?: string
    fallbackLocale?: string | false
  }): Promise<StoredDoc | null>
  updateGlobal(args: {
    global: GlobalConfig
    data: DocumentData
    locale?: string
  }): Promise<StoredDoc>

  // Version history (when versions are enabled)
  saveVersion?(args: SaveVersionArgs): Promise<StoredVersion>
  findVersions?(args: FindVersionsArgs): Promise<PaginatedVersions>
  findVersionByID?(args: {
    collection?: CollectionConfig
    global?: GlobalConfig
    parentId?: number
    versionId: number
  }): Promise<StoredVersion | null>
  findLatestDraftVersion?(args: {
    collection?: CollectionConfig
    global?: GlobalConfig
    parentId?: number
  }): Promise<StoredVersion | null>
  pruneVersions?(args: {
    collection?: CollectionConfig
    global?: GlobalConfig
    parentId?: number
    maxPerDoc: number
  }): Promise<number>
  hasVersionWithFilename?(args: {
    collection: CollectionConfig
    filename: string
  }): Promise<boolean>

  /**
   * Run operations within a database transaction.
   * If cb throws, the transaction must be rolled back.
   */
  transaction?<T>(cb: (txDb: DatabaseAdapter) => Promise<T>): Promise<T>

  // Build-time: called only by the CLI, never during a request.
  toSchemaFile(config: Config): string
  migrate(args: { migrationsDir: string }): Promise<void>
  /**
   * Names of the migrations in `migrationsDir` that \`migrate\` would run, oldest first. Only
   * reads: it creates no table. Used by \`lontar doctor\`, which skips the check without it.
   */
  pendingMigrations?(args: { migrationsDir: string }): Promise<string[]>
}
