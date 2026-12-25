# 0035: `@lontar/client`, a typed REST client

- **Status:** Accepted
- **Date:** 2026-12-25
- **Accepted:** 2026-12-25 ([#552](https://github.com/handi7/lontar-cms/issues/552))

## Context

Server code in the app that hosts Lontar uses the Local API (`getLontar`), which is typed by `lontar generate:types`.
Everything else calls REST by hand: browser components, a separate frontend, a mobile app, scripts with an API key. They
build query strings, parse errors and cast the results themselves.

What already exists:

- `lontar-types.ts` exports a type per collection and global, and a `Config` interface that maps slugs to them. It also
  augments `@lontar/core`, which is how the Local API gets its types.
- `where` is accepted as one JSON-encoded parameter as well as in bracket form.
- API keys work on every collection and global route, and are refused on user management.

Importing `lontar.config.ts` into a client is not an option: the config is server-only (Architecture Rule 1). An app that
only talks to the API should not have to install `@lontar/core`, with Better Auth, Hono and Sharp behind it.

This ADR decides the contract. It changes no code.

## Decision

### 1. One small package

`@lontar/client` has no dependencies, including `@lontar/core`, and uses only `fetch`, `URL`, `Headers` and `FormData`. It runs in
browsers, Node, Deno, Bun and edge runtimes.

```ts
import { createClient } from '@lontar/client'
import type { Config } from './lontar-types'

const client = createClient<Config>({
  url: 'https://example.com/api',
  apiKey: process.env.LONTAR_API_KEY,
})

const { docs } = await client.find('posts', { where: { slug: { equals: 'hello' } }, depth: 1 })
```

### 2. Types come from `Config`

The type argument is the generated `Config`. It is passed explicitly instead of through module augmentation, so one app can
talk to two Lontar instances. Without it, slugs are `string` and documents are records.

`Config` gains the entries the client needs, next to `collections` and `globals`: `collectionsAll` and `globalsAll` (the
shape for `locale: 'all'`), `collectionsInput` (without joins) and `locale`. This adds to the interface and breaks nothing.

The `declare module '@lontar/core'` block does not compile in an app without `@lontar/core`. `lontar generate:types
--client` leaves it out, and `--output` already chooses the path, so a monorepo can write a second file for its frontend.

### 3. Methods follow the Local API

| Collections                                      | Globals                                       |
| ------------------------------------------------ | --------------------------------------------- |
| `find(slug, options?)`                           | `findGlobal(slug, options?)`                  |
| `findByID(slug, id, options?)`                   |                                               |
| `create(slug, data, options?)`                   |                                               |
| `update(slug, id, data, options?)`               | `updateGlobal(slug, data, options?)`          |
| `delete(slug, id, options?)`                     |                                               |
| `publish(slug, id, options?)`, `unpublish(...)`  | `publishGlobal(slug)`, `unpublishGlobal(...)` |
| `findVersions(slug, id, options?)`               | `findGlobalVersions(slug, options?)`          |
| `findVersionByID(slug, id, versionId, options?)` | `findGlobalVersionByID(slug, versionId)`      |
| `restoreVersion(slug, id, versionId, options?)`  | `restoreGlobalVersion(slug, versionId)`       |

The names match, so code moves between the two. The arguments are stricter: the Local API also accepts everything in one
options object, and guesses whether an object is data or options. The client always takes `data` as its own argument.
There is no `overrideAccess` and no `user`, since the server decides both from the request.

Options are `where`, `sort`, `limit` and `page` on `find`; `depth`, `locale`, `fallbackLocale` and `draft` where the route
takes them; and on every call `signal`, `headers` and `fetchOptions` (merged into the `fetch` call, for example Next.js's
`next: { revalidate: 60 }`).

- `findByID` returns `null` for a `404`, like the Local API. Every other error status throws.
- `locale: 'all'` changes the result to the `...All` type. `depth` does not change it: a relationship stays
  `number | Author`, as in the generated types, because how deep a populated value goes also depends on access.
- `where` is typed loosely, with the known operators but any field name. Paths such as `seo.metaTitle` and `author.name`
  would need a type that is slow to check on a large config.

### 4. Uploads

`create` and `update` take a `file` option (`File` or `Blob`, with `filename` for a `Blob`) on upload collections, and send
`multipart/form-data` with the data in the format the upload route reads.

```ts
await client.create('media', { alt: 'A palm leaf' }, { file })
```

### 5. Auth

- **API key**: `apiKey` is sent as `x-api-key`. It belongs on a server. The README says so, and the client logs a warning
  when it is used in a browser.
- **Cookies**: the browser sends the session cookie on the same origin by itself. For another origin, set
  `credentials: 'include'`; allowing that origin is up to the app that mounts Lontar.
- **On behalf of a visitor**: `headers` may be a function, so server code can forward the incoming cookie on each call.
- `client.auth.signIn({ email, password })`, `client.auth.signOut()` and `client.auth.me()`, which returns the user or
  `null`. Anything else in Better Auth is reached with its own client.

### 6. Custom endpoints

`client.request<T>(path, { method, query, body, ... })` adds the base URL, auth, encoding and error handling to any path:

```ts
const { pending } = await client.request<{ pending: number }>('/stats/pending')
```

### 7. Errors

A failed response throws `LontarApiError` with `status`, `message`, `issues` (the validation issues, each with a `path`),
`retryAfter` in seconds for a `429` or `503`, and the parsed `body`. A network failure or an abort keeps the error that
`fetch` threw.

### 8. What it leaves out

No cache, no retries, no React hooks. `find` is a function that returns a promise, so it fits TanStack Query, SWR or a
framework's loader. Retrying a write is only safe when the caller knows it is.

## Alternatives considered

- **Generate a client from the OpenAPI document**: works for other languages and stays possible. For TypeScript it gives
  one method per route and collection, larger bundles and `where` as a string, and it does not match the Local API.
- **`client.posts.find()` through a `Proxy`**: reads well, but slugs contain hyphens, a slug could collide with a method,
  and it differs from the Local API.
- **Use module augmentation, as the Local API does**: no type argument needed, but it allows one Lontar per project, and
  the types would silently fall back to records when the file is not included.
- **Export the client from `@lontar/core/client`**: that entry point is shared code for the admin. The package would still
  have to be installed with all its dependencies.

## Consequences

- Frontends that are separate from the CMS get the same types as the host app.
- The client and the REST API are versioned together. A new route option needs a change in both.
- `Config` in the generated file becomes public API, not only a convenience.
- `PaginatedDocs`, `Where` and the version types are declared again in the client. A type test compares them with
  `@lontar/core`, so they cannot drift.

## Implementation

1. [#560](https://github.com/handi7/lontar-cms/issues/560): the package with reads and writes, the `Config` entries and
   `generate:types --client`.
2. [#561](https://github.com/handi7/lontar-cms/issues/561): publishing, versions, uploads, auth and `request`.
