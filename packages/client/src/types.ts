/** A document of a collection or global without generated types. */
export type DocumentData = Record<string, unknown>

/**
 * What the type argument of `createClient` must look like. The `Config` interface that
 * `lontar generate:types` writes does.
 */
export interface ClientTypes {
  collections: object
  globals: object
  /** Documents as `locale: 'all'` returns them. */
  collectionsAll?: object
  globalsAll?: object
  /** Collection documents without the fields that cannot be written. */
  collectionsInput?: object
  locale?: string
}

/** The types without a type argument: any slug, and documents as records. */
export interface UntypedConfig {
  collections: Record<string, DocumentData>
  globals: Record<string, DocumentData>
}

/** `T[Map][Slug]`, or `Fallback` when the generated types do not have it. */
type Lookup<T, Map extends string, Slug, Fallback> = T extends { [M in Map]: infer Docs }
  ? Slug extends keyof Docs
    ? Docs[Slug]
    : Fallback
  : Fallback

export type CollectionSlug<T extends ClientTypes> = keyof T['collections'] & string
export type GlobalSlug<T extends ClientTypes> = keyof T['globals'] & string

export type CollectionDoc<
  T extends ClientTypes,
  K extends CollectionSlug<T>,
  O = unknown,
> = O extends { locale: 'all' }
  ? Lookup<T, 'collectionsAll', K, T['collections'][K]>
  : T['collections'][K]

export type GlobalDoc<T extends ClientTypes, K extends GlobalSlug<T>, O = unknown> = O extends {
  locale: 'all'
}
  ? Lookup<T, 'globalsAll', K, T['globals'][K]>
  : T['globals'][K]

/** What `create` and `update` accept. The server checks which fields are required. */
export type CollectionData<
  T extends ClientTypes,
  K extends CollectionSlug<T>,
  O = unknown,
> = Partial<
  O extends { locale: 'all' }
    ? CollectionDoc<T, K, O>
    : Lookup<T, 'collectionsInput', K, T['collections'][K]>
>

export type GlobalData<T extends ClientTypes, K extends GlobalSlug<T>, O = unknown> = Partial<
  GlobalDoc<T, K, O>
>

type Locale<T extends ClientTypes> = T extends { locale: infer L extends string } ? L : string

export type FilterValue = string | number | boolean | Date | null

export interface FieldFilter {
  equals?: FilterValue
  not_equals?: FilterValue
  contains?: FilterValue
  in?: readonly FilterValue[]
  greater_than?: FilterValue
  less_than?: FilterValue
  greater_than_equal?: FilterValue
  less_than_equal?: FilterValue
}

/**
 * Conditions by field name, or by path for a field in a group, array or block (`seo.title`). All
 * must match. A relationship is compared by ID.
 */
export interface Where {
  [field: string]: FieldFilter | FilterValue | readonly Where[] | undefined
  and?: readonly Where[]
  or?: readonly Where[]
}

export interface PaginatedDocs<T> {
  docs: T[]
  totalDocs: number
  limit: number
  page: number
  totalPages: number
}

type FetchHeaders = NonNullable<RequestInit['headers']>

/** Options that every call takes. */
export interface RequestOptions {
  signal?: AbortSignal
  headers?: FetchHeaders
  /** Other settings for `fetch`, such as `cache`, or `next: { revalidate: 60 }` in Next.js. */
  fetchOptions?: Omit<RequestInit, 'method' | 'body' | 'headers' | 'signal'>
}

export interface LocaleOptions<T extends ClientTypes> extends RequestOptions {
  /** `'all'` returns an object with one value per locale for each localized field. */
  locale?: Locale<T> | 'all'
  /** The locale to use for values without a translation. `false` returns `null` for them. */
  fallbackLocale?: Locale<T> | false
}

export interface ReadOptions<T extends ClientTypes> extends LocaleOptions<T> {
  /** How many levels of relationships to replace with their documents. Default: 0. */
  depth?: number
  /** Read the latest draft. */
  draft?: boolean
}

export interface FindOptions<T extends ClientTypes> extends ReadOptions<T> {
  where?: Where
  /** Field names separated by commas. A leading `-` sorts descending. */
  sort?: string
  limit?: number
  page?: number
}

export interface WriteOptions<T extends ClientTypes> extends LocaleOptions<T> {
  /** How many levels of relationships to populate in the returned document. Default: 0. */
  depth?: number
  /** Save as a draft, without publishing. */
  draft?: boolean
}

export interface ClientOptions {
  /** Where the API is mounted, such as `https://example.com/api`, or `/api` in a browser. */
  url: string
  /** Sent as `x-api-key`. Use it on a server only: anyone can read it in a browser. */
  apiKey?: string
  /** Sent with every request. A function runs for each one, for example to forward a cookie. */
  headers?: FetchHeaders | (() => FetchHeaders | Promise<FetchHeaders>)
  /** `'include'` sends the session cookie to another origin. */
  credentials?: RequestInit['credentials']
  /** Used instead of the global `fetch`. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

export interface LontarClient<T extends ClientTypes = UntypedConfig> {
  find<K extends CollectionSlug<T>, const O extends FindOptions<T>>(
    collection: K,
    options?: O,
  ): Promise<PaginatedDocs<CollectionDoc<T, K, O>>>

  /** Returns `null` when the document does not exist. */
  findByID<K extends CollectionSlug<T>, const O extends ReadOptions<T>>(
    collection: K,
    id: number | string,
    options?: O,
  ): Promise<CollectionDoc<T, K, O> | null>

  create<K extends CollectionSlug<T>, const O extends WriteOptions<T>>(
    collection: K,
    data: CollectionData<T, K, O>,
    options?: O,
  ): Promise<CollectionDoc<T, K, O>>

  /** Fields that are left out keep their value. */
  update<K extends CollectionSlug<T>, const O extends WriteOptions<T>>(
    collection: K,
    id: number | string,
    data: CollectionData<T, K, O>,
    options?: O,
  ): Promise<CollectionDoc<T, K, O>>

  /** Returns the document that was deleted. */
  delete<K extends CollectionSlug<T>, const O extends LocaleOptions<T>>(
    collection: K,
    id: number | string,
    options?: O,
  ): Promise<CollectionDoc<T, K, O>>

  findGlobal<K extends GlobalSlug<T>, const O extends ReadOptions<T>>(
    global: K,
    options?: O,
  ): Promise<GlobalDoc<T, K, O>>

  /** Fields that are left out keep their value. */
  updateGlobal<K extends GlobalSlug<T>, const O extends WriteOptions<T>>(
    global: K,
    data: GlobalData<T, K, O>,
    options?: O,
  ): Promise<GlobalDoc<T, K, O>>
}
