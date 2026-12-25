# AGENTS.md

Context for AI coding agents working on this repo. Read this first, then follow the pointers below for detail.

## Project

Lontar (working name) is an open source, TypeScript-first headless CMS. Schema is defined in a config file; the REST API, admin panel, DB migrations, and TypeScript types are generated from it.

It takes Payload's code-first approach, with two deliberate differences:

- The admin is a **pure client-side SPA** (Vite + React). No React Server Components.
- The engine is a **Hono app**, so it mounts in Next.js, standalone Node, or other runtimes. Next.js is just one adapter.

Detailed docs:

- `docs/scope.md`: summary, design principles, MVP scope, non-goals
- `README.md`: the target public API (config, mounting, querying). Treat it as the spec.
- `docs/adr/`: architecture decision records. Read the relevant ADR before changing anything it covers.

## Stack

- Monorepo: pnpm workspaces + Turborepo
- Language: TypeScript (strict), ESM only
- DB: Drizzle ORM, MySQL and Postgres (adapter interface allows SQLite later)
- Validation: Zod, generated from field definitions and shared by server and admin
- API: Hono (REST)
- Auth: Better Auth, httpOnly session cookie
- Uploads: Sharp for resizing, local storage + S3-compatible adapter
- Admin: Vite, React, TanStack Router, TanStack Query, TanStack Table, React Hook Form, Tiptap
- Admin styling: shadcn/ui components copied into `packages/admin/src/components/ui`, on Tailwind v4 with every utility prefixed `lt:` and no preflight, scoped to `.lontar-admin` (ADR 0019); light and dark themes on `--lontar-*` tokens (ADR 0020)
- Build: tsdown/tsup for packages
- Tests: Vitest (unit/integration), Playwright (admin e2e)

## Packages

```
packages/
  core/          defineConfig, field definitions, CRUD operations, hooks, access control, Local API
  db-mysql/      Drizzle-based MySQL adapter, schema generation, migrations
  db-postgres/   Drizzle-based PostgreSQL adapter, schema generation, migrations
  storage-local/ Local disk storage adapter
  storage-s3/    S3-compatible storage adapter
  admin/         Vite + React SPA, ships prebuilt JS + scoped CSS
  next/          Next.js adapter (route handlers)
  react-router/  React Router adapter (loader and action of a resource route)
  client/        Typed REST client for browsers, separate frontends and scripts; no dependencies
  cli/           lontar migrate, migrate:create, generate:types, doctor
examples/
  next-blog/     Example app used for manual and e2e testing
  react-router/  Small example of the React Router adapter, with one e2e test
```

## Architecture rules (do not break)

1. **Server/client split.** `defineConfig()` and everything it holds (hooks, access functions, DB adapter, secrets) is server-only. The admin never imports the config. It fetches a serialized `ClientConfig` from `GET /api/_lontar/config`.
2. **`ClientConfig` is plain JSON.** No functions, no class instances, no env values. Add a `toClientConfig()` test whenever a field type gains new options.
3. **Admin is client-only.** No RSC, no `server-only` imports, no Next.js-specific APIs inside `packages/admin`.
4. **Core is framework-agnostic.** `packages/core` must not import Next.js or React.
5. **One source of validation.** Field definitions compile to Zod schemas. Do not hand-write separate validation for the server and the admin.
6. **DB access goes through the adapter interface.** Core never imports Drizzle directly.
7. **Admin CSS is scoped.** Prefix or container-scope all styles so they don't leak into the host app.

## Non-goals

Localization, field-level access control and the Postgres adapter were non-goals for v0.1 and have shipped. Do not implement these unless the current milestone says so: GraphQL, databases other than MySQL and PostgreSQL, visual page builder, public plugin system, multi-tenancy. Full list in `docs/scope.md`.

## Commands

```bash
pnpm install      # install workspace dependencies
cp .env.example .env

pnpm db:up        # start MySQL and Postgres via docker-compose.yml, wait until healthy
pnpm db:up:mysql  # start only MySQL
pnpm db:up:postgres # start only Postgres
pnpm db:down      # stop them

pnpm build        # turbo: build every package
pnpm dev          # turbo: watch-build every package
pnpm typecheck    # turbo: tsc --noEmit per package
pnpm test         # vitest across all packages (uses TEST_DATABASE_URL and TEST_POSTGRES_URL, safe for dev data)
pnpm lint         # eslint
pnpm format       # prettier --write
pnpm format:check # prettier --check

pnpm pack:packages <dir>   # pnpm pack every public package into <dir> (run pnpm build first)
pnpm smoke:packages <dir>  # install those tarballs outside the workspace and check imports, bins, types
```

Integration tests connect using `TEST_DATABASE_URL` (defaults to `mysql://lontar:lontar@127.0.0.1:3306/lontar_test`) and `TEST_POSTGRES_URL` (defaults to `postgres://lontar:lontar@127.0.0.1:5432/lontar_test`). Each test file dynamically creates and drops its own isolated database (`lontar_test_<hex>`), completely protecting the local development database (`DATABASE_URL` / `POSTGRES_URL`).

Packages build with tsdown, except `admin`, which is a Vite library build.
`publint` runs as part of each tsdown build, so a `package.json` whose `exports`
disagree with the build output fails the build rather than the install.

`pnpm install` sets up a Husky pre-commit hook that runs lint-staged (eslint --fix and
prettier on staged files only). CI (`.github/workflows/ci.yml`) runs
`format:check` → `lint` → `typecheck` → `build` → pack + smoke test → `test` → e2e on every PR
and on pushes to `main`. In parallel, the `adapters` job runs the e2e test of each framework adapter
example on MySQL. A PR whose files are all documentation (`scripts/ci/changed-code.sh`
decides) runs only `format:check`; pushes to `main` and releases always run everything. CI
restores Turbo's local cache (`.turbo/cache`), so `typecheck` and `build` replay unchanged
packages; root files that affect every package go in `globalDependencies` in `turbo.json`.

Releases are published by `.github/workflows/release.yml` when a `vX.Y.Z` tag is pushed, after
approval on the `npm` environment. Don't run `pnpm publish` by hand; see `docs/releasing.md`.

## Conventions

- Public APIs must match `README.md`. If an implementation needs a different API, propose the README change first instead of silently diverging.
- Every new field type needs: definition, Zod schema, DB column mapping, `ClientConfig` serialization, admin input component, and tests.
- Prefer small, focused PRs per milestone task.
- ESLint caps `complexity` at 10 and `sonarjs/cognitive-complexity` at 15. Split the function instead of disabling the rule; if a disable is truly needed, say why in a comment next to it.
- React components declare props as a named `interface <Component>Props`, never as an inline type on the destructured parameter. Where a component only forwards its props onward, take `props` whole, destructure what it reads in the body, and forward the rest with `{...props}`. The react-hook-form shapes (`FormControl`, `FormRegister`, `FormSetValue`, `FormWatch`) and `ControlledFieldProps<F>` live in `packages/admin/src/fields/form-types.ts`; use them instead of spelling out `Control<Record<string, unknown>>`.
- Admin styling goes through the theme utilities that `packages/admin/src/styles.css` maps in `@theme inline` — `lt:border-border`, `lt:text-muted-foreground`, `lt:bg-card`. Never write `lt:*-[var(--lontar-…)]`: an arbitrary value accepts any name, so a token that doesn't exist produces a `var()` that silently resolves to nothing. Reach for a raw token only when it has no `@theme` mapping, and then use the v4 shorthand `lt:border-(--lontar-border)`. See #183 for what the arbitrary form cost us.
- Config validators report problems as `issue(path, message)` from `packages/core/src/config/issues.ts`, with the path of the option that is wrong. Build paths with `at()`, `atItem()` and `under()`.
- Record significant decisions as a new ADR in `docs/adr/NNNN-title.md` (context, decision, consequences).

## Milestones roadmap to MVP (v0.1)

- [x] **M0: Repo setup + walking skeleton** (Done)
- [x] **M1: Standard Fields & Validation** (Done)
  - [x] #14 `fields: implement textarea, email, and slug field types`
  - [x] #15 `fields: implement checkbox, select, and date field types`
- [x] **M2: Auth & Access Control** (Done)
  - [x] #16 `auth: integrate Better Auth for admin authentication and session management`
  - [x] #17 `access: implement collection-level access control (read, create, update, delete)`
  - [x] #18 `admin: add login page and authenticated route protection`
- [x] **M3: Query Filtering, Hooks & Globals** (Done)
  - [x] #19 `api: implement advanced query filtering and sorting in REST API`
  - [x] #20 `hooks: implement collection hooks (beforeChange, afterChange, afterRead)`
  - [x] #21 `globals: support single-document globals in config, DB, REST API, and admin`
- [x] **M4: Rich Text & Relationships** (Done)
  - [x] #22 `fields: implement richText field with Tiptap editor`
  - [x] #23 `fields: implement relationship field (single and hasMany)`
  - [x] #24 `api: support depth query param to populate relationships in REST API`
  - [x] #25 `admin: relationship picker component in edit forms`
- [x] **M5: Uploads, Typegen & v0.1 Release** (Done)
  - [x] #26 `uploads: implement storage adapters (local & S3) and Sharp image resizing`
  - [x] #27 `fields: implement upload field type and media collection handling`
  - [x] #28 `cli: implement lontar generate:types command`
  - [x] #29 `examples/next-blog: complete real blog demo with auth, media, and rich text`
  - [x] Code review fixes that must land before release (checklist and fix order in #69)
    - [x] Security: #44, #45, #46, #47, #48
    - [x] Data integrity: #49 (done), #50 (done), #51 (done), #52 (done), #53 (done), #54 (done), #56 (done), #57 (done)
    - [x] Needed for #29: #59 (done), #68 (done)
    - [x] Tooling: #55 (done)
- [x] **v0.1.x: Post-release fixes** (after v0.1; checklist in #69)
  - [x] Admin UX: #60 (done), #61 (done), #62 (done), #63 (done), #64 (done)
  - [x] Other: #58 (done), #65 (done), #66 (done), #67 (done)

- [x] **M6: Admin styling with shadcn/ui + scoped Tailwind v4** (Done; tracking in #123)
  - [x] #113 Styling ADR (done)
  - [x] #114 Scoped Tailwind build and token mapping (done)
  - [x] #115 Primitives and scoped portal container (done)
  - [x] #116 Non-portal components (done; part 1 in #133)
  - [x] #117 Portal components (done; Select only, the rest moved to #136)
  - [x] #118 Date and checkbox fields (done)
  - [x] #119 Radix unit test setup (done)
  - [x] #120 Admin e2e updates (done, with #117)
  - [x] #121 Dark mode (done; system default with an in-admin toggle, ADR 0020)
  - [x] #122 Theming token documentation and Stack correction (done)
  - [x] #136 Dialog, Popover and Tooltip where they replace existing behaviour (done)

- [x] **M7: Complex fields** (Done; tracking in #151)
  - [x] #152 ADR: nested field storage and querying (done)
  - [x] #153 ADR: declarative conditional fields (done)
  - [x] #154 `group` field (done)
  - [x] #155 `array` field (done)
  - [x] #156 `blocks` field (done)
  - [x] #157 Relationship and upload fields inside nested fields (done)
  - [x] #158 Filter and sort on nested field paths (done)
  - [x] #159 Conditional fields via `admin.condition` (done)
  - [x] #160 `examples/next-blog` pages built from blocks, with e2e (done)
  - [x] Code review fixes from `main` @ 0a3d5dd, in fix order
    - [x] Correctness: #170 (done), #171 (done), #172 (done)
    - [x] Needed before M8: #173 (done), #176 (done)
    - [x] Conditional fields: #174 (done), #175 (done)
    - [x] Admin styling: #183 (done)
    - [x] Minor: #177 (done), #178 (done), #179 (done), #180 (done)
- [x] **M8: Drafts, versions & publishing** (Done; tracking in #146)
  - [x] #196 ADR: version storage and the draft/publish lifecycle (done)
  - [x] #197 ADR: live preview and outgoing webhooks (done)
  - [x] #198 `versions: { drafts: true }`, `_status` field and draft-aware reads (done)
  - [x] #199 Snapshot writes, version history API and retention (done)
  - [x] #200 `beforeValidate`, `beforeDelete` and `afterDelete` hooks (done)
  - [x] #212 Two-column edit layout with a document sidebar (done)
  - [x] #201 Admin draft and publish controls (done)
  - [x] #202 Admin version history with compare and restore (done)
  - [x] #203 Admin autosave (done)
  - [x] #204 Live preview: `admin.preview.url`, iframe pane, frontend helper (done)
  - [x] #205 Outgoing webhooks on change, publish and delete (done)
  - [x] #206 Drafts and version history for globals (done)
  - [x] #207 `examples/next-blog` draft preview and revalidation, with e2e (done)
  - [x] Code review fixes from `main` @ b78398c, in fix order
    - [x] Data loss and draft leaks: #225 (done), #226 (done), #227 (done), #228 (done), #229 (done)
    - [x] Admin editing: #230 (done), #232 (done), #233 (done), #234 (done)
    - [x] Webhooks and preview: #231 (done), #235 (done), #236 (done)
    - [x] Core lifecycle: #237 (done), #238 (done), #239 (done), #244 (done), #245 (done)
    - [x] API and schema: #240 (done), #241 (done), #243 (done)
    - [x] Minor: #242 (done), #246 (done), #247 (done), #248 (done)
    - [x] ADR decisions to record: #249 (done)
    - [x] Code review fixes from `main` @ 0069d5e: #285 (done), #286 (done), #287 (done), #288 (done)
- [x] **M9: Second database adapter** (Done; tracking in #147)
  - [x] #302 `docs: ADR for the Postgres adapter and dialect differences`
  - [x] #303 `core: remove MySQL assumptions from core and CLI`
  - [x] #304 `test: shared adapter conformance suite`
  - [x] #305 `db-postgres: package scaffold and schema generation`
  - [x] #306 `db-postgres: CRUD, filtering, relationships and transactions`
  - [x] #307 `db-postgres: nested JSON filters, versions/drafts and error mapping`
  - [x] #308 `cli: migrate and migrate:create for every adapter`
  - [x] #309 `ci: Postgres in docker-compose, CI and release`
  - [x] #310 `examples/next-blog: run on Postgres, e2e on both databases`
  - [x] Code review fixes from `main` @ f6e784b: #321 (done), #322 (done), #323 (done), #324 (done), #325 (done), #326 (done), #327 (done)
- [x] **M10: Users, roles & field-level access** (Done; tracking in #148)
  - [x] #336 `docs: ADR for users, roles and the auth data model`
  - [x] #337 `docs: ADR for field-level access control`
  - [x] #338 `auth: roles on users, stored on both adapters`
  - [x] #339 `access: enforce field-level access in operations`
  - [x] #340 `api: permissions endpoint for the admin`
  - [x] #341 `admin: hide and lock UI by collection and field permissions`
  - [x] #342 `auth: user management API`
  - [x] #343 `admin: users screen and account page`
  - [x] #344 `auth: email transport, password reset, invites and verification`
  - [x] #345 `auth: API keys for machine-to-machine REST access`
  - [x] #346 `auth: rate limiting for Lontar auth routes and multi-instance storage`
  - [x] #347 `examples/next-blog: roles and field-level access, with e2e`
  - [x] Code review fixes from `main` @ ba56140, in fix order
    - [x] Exploitable from outside: #360 (done), #361 (done), #362 (done), #363 (done)
    - [x] Data loss and leaks: #364 (done), #365 (done), #366 (done), #367 (done)
    - [x] Auth lifecycle: #368 (done), #369 (done), #371 (done), #370 (done), #377 (done), #378 (done)
    - [x] Access and API: #372 (done), #375 (done), #381 (done)
    - [x] Admin: #373 (done), #374 (done)
    - [x] Invites and email: #376 (done), #382 (done)
    - [x] Minor: #379 (done), #380 (done), #383 (done), #384 (done)
    - [x] Docs: #385 (done)
    - [x] Code review fixes from `main` @ b738d69: #412 (done), #413 (closed, intentional per #370), #414 (done), #415 (done)
- [x] **M11: Localization** (Done; tracking in #149)
  - [x] #420 `docs: ADR for localized content storage and the locale lifecycle`
  - [x] #421 `core: localization config and the localized field option`
  - [x] #422 `db: localized schema generation on both adapters`
  - [x] #423 `db: read, write, filter and sort localized values in both adapters`
  - [x] #424 `api: locale and fallbackLocale in REST, Local API, hooks and access`
  - [x] #425 `versions: locale-aware drafts, autosave, publish and restore`
  - [x] #426 `cli: data-preserving migrations when enabling localization or toggling localized`
  - [x] #427 `cli: localized types from generate:types`
  - [x] #428 `admin: locale switcher and localized edit forms`
  - [x] #429 `admin: active locale in list view, pickers, version compare and live preview`
  - [x] #430 `webhooks: locale in webhook payloads and preview URLs`
  - [x] #431 `examples/next-blog: two-locale blog with e2e`
  - [x] Code review fixes from `main` @ d16fd22, in fix order
    - [x] Data loss and leaks: #446 (done), #447 (done), #448 (done)
    - [x] Schema and validation: #449 (done), #450 (done)
    - [x] Locale resolution: #451 (done), #452 (done), #453 (done), #454 (done)
    - [x] Admin: #455 (done)
- [x] **M12: Admin UX & extensibility** (Done; tracking in #150)
  - [x] #459 `docs: ADR 0029 and extensibility API in README` (done)
  - [x] #213 `admin: collapsible nav sidebar with mobile drawer` (done)
  - [x] #214 `admin: list view state in URL` (done)
  - [x] #215 `admin: command palette for navigation (⌘K)` (done)
  - [x] #460 `admin: row selection with bulk delete and publish/unpublish` (done)
  - [x] #461 `admin: column picker for list view` (done)
  - [x] #462 `admin: media library view for upload collections` (done)
  - [x] #463 `admin: global search across collections in command palette` (done)
  - [x] #181 `admin: name component prop types and destructure props in the body` (done)
  - [x] #464 `core: custom endpoints in defineConfig, on collections and on globals` (done)
  - [x] #465 `admin: component registry and custom field inputs` (done)
  - [x] #466 `admin: dashboard widgets` (done)
  - [x] #467 `admin: custom views with a sidebar entry and access` (done)
  - [x] #468 `admin: declarative row and document actions` (done)
  - [x] #469 `admin: declarative bulk actions` (done)
  - [x] #470 `core: row-level constraints returned from collection access functions` (done)
  - [x] #471 `examples/next-blog: extensibility demo with e2e` (done)

- [x] **M13: Content model completeness** (Done; tracking in #500)
  - [x] #501 `docs: ADR 0031 and API for json, radio, code, point and hasMany scalar fields` (done)
  - [x] #502 `docs: ADR 0032 and API for layout fields (tabs, row, collapsible)` (done)
  - [x] #503 `docs: ADR 0033 and API for polymorphic relationships and join fields` (done)
  - [x] #504 `fields: implement the code field` (done)
  - [x] #505 `fields: implement the json field` (done)
  - [x] #506 `fields: implement the radio field` (done)
  - [x] #507 `fields: implement the point field` (done)
  - [x] #508 `fields: hasMany for text and number` (done)
  - [x] #509 `fields: tabs, row and collapsible layout fields in core` (done)
  - [x] #510 `admin: render tabs, row and collapsible layout fields` (done)
  - [x] #511 `fields: polymorphic relationships in core and both adapters` (done)
  - [x] #512 `admin: polymorphic relationship picker` (done)
  - [x] #513 `fields: implement the join field in core and both adapters` (done)
  - [x] #514 `admin: show join fields on the edit form` (done)
  - [x] #515 `cli: types and data-preserving migrations for the M13 fields` (done)
  - [x] #516 `examples/next-blog: content model demo with e2e` (done)
  - [x] Fixes found on the way: #540 (done), #541 (done), #542 (done), #544 (done), #548 (done)

- [ ] **M14: DX & adoption** (tracking in #518)
  - [x] #551 `docs: ADR 0034 and API for the OpenAPI document` (done)
  - [x] #552 `docs: ADR 0035 and API for @lontar/client` (done)
  - [x] #553 `docs: ADR 0036 and API for framework adapters` (done)
  - [x] #554 `docs: ADR 0037 and API for create-lontar-app and lontar doctor` (done)
  - [x] #555 `docs: ADR 0038 for the docs site` (done)
  - [x] #556 `core: config errors name the failing path` (done)
  - [x] #557 `cli: implement lontar doctor` (done)
  - [x] #558 `core: generate the OpenAPI document for collections, globals and auth` (done)
  - [x] #559 `core, cli: custom endpoints in the OpenAPI document and lontar generate:openapi` (done)
  - [x] #560 `client: @lontar/client with typed reads and writes` (done)
  - [x] #561 `client: publishing, versions, uploads, auth and custom endpoints` (done)
  - [x] #562 `react-router: framework adapter` (done)
  - [ ] #563 `astro: framework adapter`
  - [ ] #564 `create-lontar-app: scaffold a Next.js project`
  - [ ] #565 `ci: check a scaffolded project on both databases`
  - [ ] #566 `docs: set up the docs site`
  - [ ] #567 `docs: move the README guides into the docs site`
  - [ ] #568 `docs: API reference, ADR index and versions per release`
  - [x] Fixes found on the way: #577 (done)

Planned after M14, not yet broken into issues: **M15** content operations (scheduled publish, trash, audit log, import/export, edit conflicts), **M16** auth and security (OAuth, 2FA, session management, security audit), **M17** media 2.0 (crop and focal point, image formats, presigned uploads, folders), **M18** runtimes and SQLite, **M19** v1.0 hardening. Each starts with a plan and its own tracking issue.

Update this section when a milestone or issue is done.

## Working agreement

- Before starting a milestone or any change touching more than one package, propose a plan and wait for approval.
- Run typecheck and tests before declaring a task done.
- When merging PRs into `main`, always use regular merge commits (`gh pr merge --merge`), never squash merge.
- If something in this file, `README.md`, or `docs/` is unclear or contradicts itself, ask instead of guessing.
