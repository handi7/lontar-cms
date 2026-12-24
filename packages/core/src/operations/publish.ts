import { checkAccess, sanitizeDocRead } from '../access'
import type { AuthUser } from '../auth/types'
import type { DocStatus } from '../client/system-fields'
import { clientFieldsToZod } from '../client/zod'
import { toClientCollection, toClientGlobal } from '../config/to-client-config'
import type { CollectionConfig, Config, GlobalConfig } from '../config/types'
import type { DatabaseAdapter, DocumentData } from '../database/adapter'
import type { Fields } from '../fields/types'
import { runBeforeValidateHooks } from '../hooks'
import type { DocStatusTransition } from '../hooks/types'
import { populateDoc } from '../populate'
import { cleanupReplacedMedia } from '../server/routes/collection-upload'
import { AccessDeniedError, NotFoundError, ValidationError } from './errors'
import {
  extractLocaleCodes,
  normalizeLocalizedGroups,
  projectCanonicalDoc,
  resolveOperationLocale,
} from './locale'
import { executeGlobalUpdate, executeUpdate, type MutationExecutionResult } from './mutation'
import { assertRowAccess } from './row-access'

export interface PublishOperationArgs {
  config: Config
  collection: CollectionConfig
  id: number
  depth?: number
  overrideAccess?: boolean
  user?: AuthUser | null
  req?: Request
  locale?: string
  fallbackLocale?: string | false
}

export interface PublishGlobalOperationArgs {
  config: Config
  global: GlobalConfig
  depth?: number
  overrideAccess?: boolean
  user?: AuthUser | null
  req?: Request
  locale?: string
  fallbackLocale?: string | false
}

type MutationFailure = Extract<MutationExecutionResult, { success: false }>

function handleMutationResult(result: MutationFailure, id: number, action: string): never {
  if (result.status === 400 && 'issues' in result.body) {
    throw new ValidationError('Validation failed', { issues: result.body.issues })
  }
  if (result.status === 404) {
    throw new NotFoundError(result.body.error ?? `Document with ID ${id} not found`)
  }
  throw new Error(result.body.error ?? `${action} failed`)
}

async function resolvePublishPayload(
  db: Config['db'],
  collection: CollectionConfig,
  id: number,
  originalDoc: DocumentData,
  statusTransition: DocStatusTransition,
): Promise<DocumentData> {
  if (statusTransition === 'publish' && collection.versions && db.findLatestDraftVersion) {
    const latestDraft = await db.findLatestDraftVersion({ collection, parentId: id })
    if (latestDraft) {
      return normalizeLocalizedGroups(latestDraft.snapshot, collection.fields)
    }
  }
  // Unpublishing only flips `_status`. Re-sending the loaded document would write the
  // `locale: 'all'` dictionaries back as the value of a single locale (#480).
  return statusTransition === 'unpublish' ? {} : originalDoc
}

async function maybeCleanupPublishedMedia(
  args: PublishOperationArgs,
  originalDoc: DocumentData,
  resultDoc: DocumentData,
  statusTransition: DocStatusTransition,
): Promise<void> {
  if (args.collection.upload && statusTransition === 'publish') {
    await cleanupReplacedMedia(args.config, originalDoc, resultDoc)
  }
}

function validatePublishData(
  collection: CollectionConfig,
  data: DocumentData,
  originalDoc?: DocumentData,
  localeOpts?: { locale?: string; locales?: readonly string[] },
): DocumentData {
  const clientCol = toClientCollection(collection)
  const schema = clientFieldsToZod(clientCol.fields, {
    originalDoc,
    locale: localeOpts?.locale,
    locales: localeOpts?.locales,
  })
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new ValidationError('Validation failed', { issues: parsed.error.issues })
  }
  return parsed.data
}

async function prepareTransitionDocumentPayload(
  collection: CollectionConfig,
  publishPayload: DocumentData,
  originalDoc: DocumentData,
  status: DocStatus,
  statusTransition: DocStatusTransition,
  req?: Request,
  localeOpts?: { locale?: string; locales?: readonly string[] },
): Promise<DocumentData> {
  const dataForUpdate: DocumentData = { ...publishPayload, _status: status }
  if (statusTransition === 'publish') {
    const hookData = await runBeforeValidateHooks({
      collection,
      data: dataForUpdate,
      operation: 'update',
      originalDoc,
      status,
      previousStatus: (originalDoc._status as DocStatus | undefined) ?? 'draft',
      statusTransition,
      req,
      locale: localeOpts?.locale,
    })
    const validatedData = validatePublishData(collection, hookData, originalDoc, localeOpts)
    return { ...hookData, ...validatedData, _status: status }
  }
  if (statusTransition === 'unpublish') {
    const hookData = await runBeforeValidateHooks({
      collection,
      data: dataForUpdate,
      operation: 'update',
      originalDoc,
      status,
      previousStatus: (originalDoc._status as DocStatus | undefined) ?? 'published',
      statusTransition,
      req,
      locale: localeOpts?.locale,
    })
    return { ...hookData, _status: status }
  }
  return dataForUpdate
}

function resolveProjectedDoc(
  doc: DocumentData,
  fields: Fields | readonly unknown[],
  config: Config,
  locale?: string,
  fallbackLocale?: string | false,
): DocumentData {
  if (!config.localization || locale === 'all') {
    return doc
  }
  return projectCanonicalDoc(doc, fields, {
    locale,
    fallbackLocale,
    defaultLocale: config.localization.defaultLocale,
  })
}

async function runWithTx<T>(
  db: DatabaseAdapter,
  fn: (txDb: DatabaseAdapter) => Promise<T>,
): Promise<T> {
  return db.transaction ? db.transaction(fn) : fn(db)
}

async function finalizeTransitionDoc<T>(
  args: PublishOperationArgs,
  resultDoc: DocumentData,
  locale?: string,
  fallbackLocale?: string | false,
): Promise<T> {
  const docForPopulate = resolveProjectedDoc(
    resultDoc,
    args.collection.fields,
    args.config,
    locale,
    fallbackLocale,
  )
  const populated = await populateDoc(docForPopulate, {
    collection: args.collection,
    depth: args.depth ?? 0,
    collections: args.config.collections,
    localization: args.config.localization,
    db: args.config.db,
    user: args.user ?? null,
    req: args.req,
    overrideAccess: args.overrideAccess,
    locale,
    fallbackLocale,
  })
  if (args.overrideAccess) return populated as T
  const sanitized = await sanitizeDocRead(args.collection.fields, populated, args.user ?? null, {
    id: args.id,
    doc: populated,
    req: args.req,
    locale,
  })
  return sanitized as T
}

async function transitionDocumentStatus<T = DocumentData>(
  args: PublishOperationArgs,
  status: DocStatus,
  statusTransition: DocStatusTransition,
  action: string,
): Promise<T> {
  if (!args.collection.versions?.drafts) {
    throw new ValidationError(`Drafts are not enabled for collection "${args.collection.slug}"`)
  }

  const { locale, fallbackLocale } = resolveOperationLocale(
    args.config,
    args.locale,
    args.fallbackLocale,
  )
  const locales = extractLocaleCodes(args.config)
  const isLocalized = Boolean(args.config.localization)
  const updateLocale = isLocalized && statusTransition === 'publish' ? 'all' : locale

  if (!args.overrideAccess) {
    await assertRowAccess({
      config: args.config,
      collection: args.collection,
      id: args.id,
      user: args.user,
      operations: ['update'],
      locale,
      fallbackLocale,
      req: args.req,
    })
  }

  const runTransition = async (
    txDb: DatabaseAdapter,
  ): Promise<{
    resultDoc: DocumentData
    originalDoc: DocumentData
    dispatchWebhooks?: () => void
  }> => {
    const originalDoc = await txDb.findByID({
      collection: args.collection,
      id: args.id,
      forUpdate: true,
      locale: isLocalized ? 'all' : undefined,
    })
    if (!originalDoc) {
      throw new NotFoundError(`Document with ID ${args.id} not found`)
    }

    const publishPayload = await resolvePublishPayload(
      txDb,
      args.collection,
      args.id,
      originalDoc,
      statusTransition,
    )

    const finalData = await prepareTransitionDocumentPayload(
      args.collection,
      publishPayload,
      originalDoc,
      status,
      statusTransition,
      args.req,
      { locale: updateLocale, locales },
    )

    const result = await executeUpdate({
      collection: args.collection,
      id: args.id,
      data: finalData,
      originalDoc,
      db: txDb,
      req: args.req,
      status,
      statusTransition,
      userId: args.user?.id,
      config: args.config,
      deferWebhooks: true,
      locale: updateLocale,
      webhookLocale: locale,
    })

    if (!result.success) {
      handleMutationResult(result, args.id, action)
    }

    return { resultDoc: result.doc, originalDoc, dispatchWebhooks: result.dispatchWebhooks }
  }

  const { resultDoc, originalDoc, dispatchWebhooks } = await runWithTx(
    args.config.db,
    runTransition,
  )

  dispatchWebhooks?.()

  await maybeCleanupPublishedMedia(args, originalDoc, resultDoc, statusTransition)

  return finalizeTransitionDoc<T>(args, resultDoc, locale, fallbackLocale)
}

export function publishOperation<T = DocumentData>(args: PublishOperationArgs): Promise<T> {
  return transitionDocumentStatus<T>(args, 'published', 'publish', 'Publish')
}

export function unpublishOperation<T = DocumentData>(args: PublishOperationArgs): Promise<T> {
  return transitionDocumentStatus<T>(args, 'draft', 'unpublish', 'Unpublish')
}

async function assertGlobalPublishAccess(
  global: GlobalConfig,
  user?: AuthUser | null,
  locale?: string,
  req?: Request,
): Promise<void> {
  const allowed = await checkAccess(global.access?.update, { user: user ?? null, locale, req })
  if (!allowed) {
    throw new AccessDeniedError('Access denied', { user })
  }
}

async function resolveGlobalPublishPayload(
  db: Config['db'],
  global: GlobalConfig,
  originalDoc: DocumentData,
  statusTransition: DocStatusTransition,
): Promise<DocumentData> {
  if (statusTransition === 'publish' && global.versions && db.findLatestDraftVersion) {
    const parentId = Number(originalDoc.id ?? 1)
    const latestDraft = await db.findLatestDraftVersion({ global, parentId })
    if (latestDraft) {
      return normalizeLocalizedGroups(latestDraft.snapshot, global.fields)
    }
  }
  return originalDoc
}

function assertGlobalTransitionSuccess(
  result: Awaited<ReturnType<typeof executeGlobalUpdate>>,
  action: string,
): asserts result is { success: true; doc: DocumentData } {
  if (!result.success) {
    if (result.status === 400 && 'issues' in result.body) {
      throw new ValidationError('Validation failed', { issues: result.body.issues as unknown[] })
    }
    throw new Error(result.body.error ?? `${action} failed`)
  }
}

async function populateGlobalTransitionDoc<T>(args: {
  doc: DocumentData
  global: GlobalConfig
  config: Config
  depth?: number
  user?: AuthUser | null
  req?: Request
  overrideAccess?: boolean
  locale?: string
  fallbackLocale?: string | false
}): Promise<T> {
  if (args.depth !== undefined && args.depth > 0) {
    const populated = await populateDoc(args.doc, {
      collection: { slug: args.global.slug, fields: args.global.fields },
      depth: args.depth,
      collections: args.config.collections,
      localization: args.config.localization,
      db: args.config.db,
      user: args.user ?? null,
      req: args.req,
      overrideAccess: args.overrideAccess,
      locale: args.locale,
      fallbackLocale: args.fallbackLocale,
    })
    return populated as T
  }
  return args.doc as T
}

function validateGlobalPublishData(
  global: GlobalConfig,
  data: DocumentData,
  originalDoc?: DocumentData,
  localeOpts?: { locale?: string; locales?: readonly string[] },
): DocumentData {
  const clientGlobal = toClientGlobal(global)
  const schema = clientFieldsToZod(clientGlobal.fields, {
    originalDoc,
    locale: localeOpts?.locale,
    locales: localeOpts?.locales,
  })
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new ValidationError('Validation failed', { issues: parsed.error.issues })
  }
  return parsed.data
}

async function prepareTransitionGlobalPayload(
  global: GlobalConfig,
  publishPayload: DocumentData,
  originalDoc: DocumentData,
  status: DocStatus,
  statusTransition: DocStatusTransition,
  req?: Request,
  localeOpts?: { locale?: string; locales?: readonly string[] },
): Promise<DocumentData> {
  const dataForUpdate: DocumentData = { ...publishPayload, _status: status }
  if (statusTransition === 'publish') {
    const hookData = await runBeforeValidateHooks({
      global,
      data: dataForUpdate,
      operation: 'update',
      originalDoc,
      status,
      previousStatus: (originalDoc._status as DocStatus | undefined) ?? 'draft',
      statusTransition,
      req,
      locale: localeOpts?.locale,
    })
    const validatedData = validateGlobalPublishData(global, hookData, originalDoc, localeOpts)
    return { ...hookData, ...validatedData, _status: status }
  }
  if (statusTransition === 'unpublish') {
    const hookData = await runBeforeValidateHooks({
      global,
      data: dataForUpdate,
      operation: 'update',
      originalDoc,
      status,
      previousStatus: (originalDoc._status as DocStatus | undefined) ?? 'published',
      statusTransition,
      req,
      locale: localeOpts?.locale,
    })
    return { ...hookData, _status: status }
  }
  return dataForUpdate
}

async function finalizeGlobalTransitionDoc<T>(
  args: PublishGlobalOperationArgs,
  resultDoc: DocumentData,
  locale?: string,
  fallbackLocale?: string | false,
): Promise<T> {
  const docForPopulate = resolveProjectedDoc(
    resultDoc,
    args.global.fields,
    args.config,
    locale,
    fallbackLocale,
  )
  const populated = await populateGlobalTransitionDoc<T>({
    doc: docForPopulate,
    global: args.global,
    config: args.config,
    depth: args.depth,
    user: args.user,
    req: args.req,
    overrideAccess: args.overrideAccess,
    locale,
    fallbackLocale,
  })
  if (args.overrideAccess) return populated
  const sanitized = await sanitizeDocRead(
    args.global.fields,
    populated as DocumentData,
    args.user ?? null,
    { doc: populated as DocumentData, req: args.req, locale },
  )
  return sanitized as T
}

async function transitionGlobalStatus<T = DocumentData>(
  args: PublishGlobalOperationArgs,
  status: DocStatus,
  statusTransition: DocStatusTransition,
  action: string,
): Promise<T> {
  if (!args.global.versions?.drafts) {
    throw new ValidationError(`Drafts are not enabled for global "${args.global.slug}"`)
  }

  const { locale, fallbackLocale } = resolveOperationLocale(
    args.config,
    args.locale,
    args.fallbackLocale,
  )
  const locales = extractLocaleCodes(args.config)
  const isLocalized = Boolean(args.config.localization)
  const updateLocale = isLocalized && statusTransition === 'publish' ? 'all' : locale

  if (!args.overrideAccess) {
    await assertGlobalPublishAccess(args.global, args.user, locale, args.req)
  }

  const runTransition = async (
    txDb: DatabaseAdapter,
  ): Promise<{ resultDoc: DocumentData; dispatchWebhooks?: () => void }> => {
    const originalDoc = await txDb.findGlobal({
      global: args.global,
      forUpdate: true,
      locale: isLocalized ? 'all' : undefined,
    })
    if (!originalDoc) {
      throw new NotFoundError(`Global "${args.global.slug}" not found`)
    }

    const publishPayload = await resolveGlobalPublishPayload(
      txDb,
      args.global,
      originalDoc,
      statusTransition,
    )

    const finalData = await prepareTransitionGlobalPayload(
      args.global,
      publishPayload,
      originalDoc,
      status,
      statusTransition,
      args.req,
      { locale: updateLocale, locales },
    )

    const result = await executeGlobalUpdate({
      global: args.global,
      existing: originalDoc,
      data: finalData,
      db: txDb,
      req: args.req,
      status,
      statusTransition,
      userId: args.user?.id,
      config: args.config,
      deferWebhooks: true,
      locale: updateLocale,
      webhookLocale: locale,
    })

    assertGlobalTransitionSuccess(result, action)
    return { resultDoc: result.doc, dispatchWebhooks: result.dispatchWebhooks }
  }

  const { resultDoc, dispatchWebhooks } = await runWithTx(args.config.db, runTransition)

  dispatchWebhooks?.()

  return finalizeGlobalTransitionDoc<T>(args, resultDoc, locale, fallbackLocale)
}

export function publishGlobalOperation<T = DocumentData>(
  args: PublishGlobalOperationArgs,
): Promise<T> {
  return transitionGlobalStatus<T>(args, 'published', 'publish', 'Publish')
}

export function unpublishGlobalOperation<T = DocumentData>(
  args: PublishGlobalOperationArgs,
): Promise<T> {
  return transitionGlobalStatus<T>(args, 'draft', 'unpublish', 'Unpublish')
}
