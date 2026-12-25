# @lontar/react-router

React Router adapter for [Lontar](https://github.com/handi7/lontar-cms). It serves the Lontar REST API from a resource route.

```bash
pnpm add @lontar/react-router
```

```ts
// app/routes/api.ts, registered as route('api/*', 'routes/api.ts')
import { createRouteHandlers } from '@lontar/react-router'
import config from '../../lontar.config'

const lontar = createRouteHandlers(config, {
  baseURL: process.env.LONTAR_URL, // e.g. http://localhost:3000
})
export const loader = lontar.loader
export const action = lontar.action
```

Write the two exports out. React Router's build fails on `export const { loader, action } = ...`.

`baseURL` is your app's public origin, used by Better Auth for redirects and origin checks.

It needs a Node server (`@react-router/node`) and `@lontar/core` as a peer dependency. For the admin panel, see [`@lontar/admin`](https://www.npmjs.com/package/@lontar/admin). See the [main README](https://github.com/handi7/lontar-cms#mount-in-react-router) for the full setup, and [`examples/react-router`](https://github.com/handi7/lontar-cms/tree/main/examples/react-router) for a working app.

## License

MIT
