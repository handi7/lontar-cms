# 0036: Framework adapters: React Router and Astro first

- **Status:** Accepted
- **Date:** 2026-12-25
- **Accepted:** 2026-12-25 ([#553](https://github.com/handi7/lontar-cms/issues/553))

## Context

`@lontar/next` is the only adapter. The README also shows standalone Node, where `createLontar()` returns a Hono app with
a `fetch` handler. The engine is framework-agnostic (Architecture Rule 4) and the admin is a client-only SPA
([ADR 0001](0001-spa-admin.md)), so other frameworks should need little. "Little" was never tested, though, and people
choose a CMS by whether their framework is on the list.

An adapter has to answer three questions:

1. How does the framework hand every method under `/api/*` to a `fetch` handler?
2. How does it serve the admin at `/admin/*`, without rendering it on the server?
3. Can its server code load `lontar.config.ts`, with Sharp, Better Auth and a database driver behind it?

Prototypes were built with the packed `0.8.0` packages, on Node with MySQL: React Router 8.5 and Astro 7.5. TanStack Start
was compared from its documentation and not run.

| Question         | React Router 8                                     | Astro 7                                         | TanStack Start 1                                       |
| ---------------- | -------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------ |
| API              | Resource route with `loader` and `action`          | Endpoint with `ALL`                             | Server route with a handler per method                 |
| Admin            | A route component                                  | `client:only="react"` island                    | A route with `ssr: false`                              |
| Server code      | Works, dependencies stay external                  | Works, with `@astrojs/node`                     | Expected to work, not tried                            |
| Found on the way | Rejects destructured `loader` and `action` exports | Blocks uploads until the public host is allowed | Replaced its first API route format with server routes |

## Decision

### 1. React Router and Astro get a package, TanStack Start gets a recipe

- **React Router** (and so Remix, which became React Router 7) is the largest React framework after Next.js.
- **Astro** is where content sites are built, and the one with the least overlap with Next.js.
- **TanStack Start** can use `createLontar(config).fetch` directly. The docs site shows how. It gets a package when its
  server route API has been stable for a while and someone asks for it.

### 2. An adapter is only the glue

An adapter package:

- depends on `@lontar/core` as a peer, and on its framework only for types, as an optional peer
- exports one function that takes `(config, options)`, with the options of `createLontar`
- passes the `Request` through unchanged, and returns the `Response`
- has no admin component, no CLI and no config of its own

The admin is mounted by the app with three lines, as in Next.js. Wrapping it would tie `@lontar/admin` to each framework
and hide where to pass `components`.

### 3. The API

```ts
// React Router: app/routes/api.ts, registered as route('api/*', 'routes/api.ts')
import { createRouteHandlers } from '@lontar/react-router'

const lontar = createRouteHandlers(config, { baseURL: process.env.LONTAR_URL })
export const loader = lontar.loader
export const action = lontar.action
```

The two exports are written out. React Router removes server exports from the client bundle by name, and its build fails
on `export const { loader, action } = ...`.

```ts
// Astro: src/pages/api/[...lontar].ts
import { createAPIRoute } from '@lontar/astro'

export const prerender = false
export const ALL = createAPIRoute(config, { baseURL: process.env.LONTAR_URL })
```

Astro checks that a form post comes from the site's own origin, and `multipart/form-data` counts as one. It does not trust
the `Host` header, so behind Node it takes the origin to be `localhost` and answers uploads with `403`. The fix is
`security.allowedDomains` with the public host. Turning off `security.checkOrigin` also works, but drops the protection
for the rest of the site, so the docs do not suggest it.

### 4. Node only

Both adapters are for Node servers (`@react-router/node`, `@astrojs/node`). Sharp and the database drivers do not run on
edge runtimes; that is M18.

### 5. Examples and tests

`examples/react-router` and `examples/astro` are small: one collection with a slug and an upload collection, a list page
and a detail page read through the Local API, the API and the admin. The full feature demo stays in `examples/next-blog`.

Each has one Playwright test, run in CI on MySQL: create the first user, upload an image, publish a document, and see it on
the page. The adapters contain no database code, so running them on Postgres as well would test the same thing twice.

## Alternatives considered

- **An Astro integration that injects the routes**: one line in `astro.config`, but the routes become invisible, passing
  `components` to the admin needs a file path in the config, and it is more code to keep in step with Astro.
- **One `@lontar/web` package with a generic `fetch` handler**: that is `createLontar(config).fetch`, which exists.
- **No packages, only recipes**: each adapter is a few lines. The package is still worth it as the place where a
  framework's changes are absorbed and tested, and it is what people search for.
- **SvelteKit, Nuxt**: both can mount the handler, but the admin needs React next to Svelte or Vue. Better served by
  running Lontar on its own and using `@lontar/client` ([ADR 0035](0035-rest-client.md)).

## Consequences

- Two more packages to release, each needing the one-time npm setup in `docs/releasing.md`.
- Two more example apps to build in CI. They run in parallel with the existing job, so a PR does not wait longer.
- Astro 7 needs Node 22.23.4 or newer, while Lontar supports 22.22.1. The requirement is stated for `@lontar/astro` only.
- A framework's new major version may need a new major of its adapter, without touching core.

## Implementation

1. [#562](https://github.com/handi7/lontar-cms/issues/562): `@lontar/react-router`, its example and the CI job.
2. [#563](https://github.com/handi7/lontar-cms/issues/563): `@lontar/astro`, its example and the Astro notes.
