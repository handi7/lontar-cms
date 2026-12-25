# 0034: OpenAPI document generated from the config

- **Status:** Accepted
- **Date:** 2026-12-25
- **Accepted:** 2026-12-25 ([#551](https://github.com/handi7/lontar-cms/issues/551))

## Context

The REST API is described in prose in the README. People who are not writing TypeScript, or who want an API explorer, a
generated client or a contract test, have nothing a tool can read. M14 also needs a source for the API reference on the
docs site ([#568](https://github.com/handi7/lontar-cms/issues/568)). GraphQL stays a non-goal, so OpenAPI is the answer for
clients in other languages.

Constraints that already hold:

- The Zod schemas compiled from field definitions are the one source of validation (Architecture Rule 5).
- Core knows its routes only as Hono registrations. Nothing describes their parameters or responses.
- `GET /api/_lontar/config` is public, so the structure of collections and fields is not a secret today. Custom endpoints
  are not part of it.
- Custom endpoints ([ADR 0029](0029-admin-extensibility.md)) return whatever their handler returns.

This ADR decides the contract. It changes no code.

## Decision

### 1. OpenAPI 3.1, built from the config

`toOpenApiDocument(config, options?)` in `@lontar/core` returns a plain JSON object. It is a pure function of the config:
no database access and no request.

The version is **3.1**, because its schemas are JSON Schema 2020-12, which is what Zod emits. In 3.0, `null` and tuples
(the `point` field) would need rewriting.

### 2. What is in it

| Included                                                                            | Left out                                                             |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Collections: list, get, create, update, delete, publish, unpublish, versions, files | Everything under `/_lontar/` except the current user (`/_lontar/me`) |
| Globals: get, update, publish, unpublish, versions                                  | Better Auth routes other than the four listed here                   |
| Auth: sign in and sign out with email, session, `GET /_lontar/me`                   | Endpoints with `openapi: false`                                      |
| Custom endpoints on the root, collections and globals                               |                                                                      |

The routes under `/_lontar/` serve the admin and change with it. Listing them would turn them into a public contract.
Routes a collection does not have (publishing without drafts, versions without `versions`, files without `upload`) are not
listed for it.

### 3. Schemas

- **Requests come from Zod.** The create and update bodies are `z.toJSONSchema()` of the schema that validates them, so
  limits and patterns cannot drift from what the server enforces. Conditional fields are described with their real schema
  but are never `required`, since whether they apply depends on the other values. `join` fields are left out: the server
  rejects them.
- **Responses come from the field definitions.** They describe shape and nullability only, without limits: a stored value
  may be older than the limit. A relationship is an ID or the related document, because `depth` decides which.
- **Names.** `components.schemas` holds `Post` (response), `PostInput` (create) and `PostUpdate` (partial), using the names
  that `lontar generate:types` produces. Recursive relationships are references, never inlined.
- **Localized fields** have the shape of a single locale. `locale` lists the configured codes and `all`, and its
  description says that `all` returns one value per locale instead.
- **`where`** is documented as a JSON-encoded parameter, which the API accepts today, with a `Where` schema. The bracket
  form is mentioned in its description. OpenAPI's `deepObject` style cannot describe nested `and` and `or`.
- **Field-level access is not reflected.** A field that some callers cannot read is optional in the response, because it is
  absent for them.
- **Errors** share one `Error` schema (`error`, `message?`, `issues?`), referenced by the `400`, `401`, `403`, `404`, `409`
  and `429` responses an operation can return.

### 4. Security

Two schemes: `session` (the cookie) and `apiKey` (`x-api-key`, with the bearer form in its description). Operations list
both. Access functions are code, so the document cannot say which operations are public; an empty requirement (`{}`) is
added to every operation that accepts anonymous callers in principle, and the description of the document says so. A custom
endpoint without `apiKey: true` lists only the session.

### 5. Serving it

`GET <basePath>/_lontar/openapi.json`, enabled by default, for **any signed-in user or API key**.

```ts
export default defineConfig({
  openapi: {
    info: { title: 'Acme API', version: '2.1.0', description: 'Content for acme.com' },
    access: () => true, // default: any signed-in user
  },
  // ...
})
```

- `openapi: false` removes the route (`404`). `toOpenApiDocument()` and the CLI still work.
- The default is not public, because the document lists custom endpoints, which nothing else reveals.
- `access` takes the same function as an endpoint's. A failing check is `401` without a user and `403` with one.
- Every caller who may read it gets the same document. Filtering it per user would mean running access functions without a
  document to check, and would make it depend on who exported it.
- `info.title` defaults to `Lontar API`, `info.version` to `1.0.0`. `servers` holds `basePath`, preceded by `baseURL` when
  it is set.

Lontar does not ship an API explorer. The README shows how to point one at the URL.

### 6. Custom endpoints

An endpoint may describe itself:

```ts
{
  name: 'approve',
  method: 'post',
  path: '/:id/approve',
  openapi: {
    summary: 'Approve a post',
    query: z.object({ notify: z.boolean().optional() }),
    body: z.object({ note: z.string().max(500) }),
    response: z.object({ approved: z.boolean() }),
  },
  handler: /* ... */,
}
```

- `query`, `body` and `response` take a Zod 4 schema or a JSON Schema object.
- It is **documentation only**. Lontar does not validate the request with it; a handler that wants that calls the schema
  itself. Validating silently for some endpoints and not for others would be worse than not validating.
- An endpoint without `openapi` is listed with its path, parameters and security, and an unspecified response.
- `openapi: false` leaves the endpoint out.

### 7. Operation IDs

`<collection>_<operation>` (`posts_find`, `posts_findByID`), `globals_<global>_<operation>`, `auth_<operation>`, and
`endpoint_<name>` or `<collection>_endpoint_<name>` for custom endpoints. Slugs are written in camelCase. Slugs cannot
contain an underscore, so the IDs are unique. Generators turn them into method names, so changing them is a breaking change.

### 8. Exporting it

`lontar generate:openapi [--output openapi.json] [--check]` writes the document. `--check` writes nothing and exits with `1`
when the file is missing or out of date, for CI. Keys are in a stable order, so the file has useful diffs.

## Alternatives considered

- **`@hono/zod-openapi`**: routes would be declared with it, and the document would follow. Lontar's routes are generic
  (`/:collection`), while the document needs one path per collection, so the declarations would exist only for the document.
- **Generate from the TypeScript types**: limits, patterns and formats are lost, and it needs a file from the CLI.
- **OpenAPI 3.0**: supported by a few older tools, but it needs a second schema dialect. Converters exist for those tools.
- **Public by default, like ClientConfig**: ClientConfig is public because the login screen needs it. Nothing needs this
  document before signing in.
- **Validate custom endpoints with their `openapi` schemas**: useful, but it is a change to the endpoint contract, not to
  its description. It can be proposed separately.

## Consequences

- The API reference, `lontar generate:openapi` and third-party generators share one source.
- A new field type needs a response schema in addition to its Zod schema. The converter is a record keyed by field type, so
  leaving one out is a type error.
- A new built-in route has to be added to the document by hand. A test compares the registered routes with the document and
  an explicit list of internal ones, so a forgotten route fails it.
- The names in `components.schemas` and the operation IDs become public API.

## Implementation

1. [#558](https://github.com/handi7/lontar-cms/issues/558): the document for collections, globals and auth, and its route.
2. [#559](https://github.com/handi7/lontar-cms/issues/559): custom endpoints and `lontar generate:openapi`.
